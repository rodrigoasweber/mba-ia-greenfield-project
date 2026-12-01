import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageUploadRejectedError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { VideoProcessingQueue } from '../video-processing/video-processing.queue';
import type { CompleteUploadDto } from './dto/complete-upload.dto';
import type { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import type { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import type { RefreshUploadPartsDto } from './dto/refresh-upload-parts.dto';
import type {
  UploadPartsDto,
  VideoUploadResponseDto,
} from './dto/video-upload-response.dto';
import { Video, VideoProcessingStatus } from './entities/video.entity';
import { generatePublicId, PUBLIC_ID_PATTERN } from './public-id.util';
import {
  PUBLIC_ID_UNIQUE_CONSTRAINT,
  VIDEO_FAILURE_REASONS,
  VIDEO_UPLOAD,
  videoOriginalKey,
} from './videos.constants';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  InvalidUploadPartsException,
  InvalidUploadStateException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from './videos.exceptions';

const isPublicIdCollision = (error: unknown): boolean => {
  if (!(error instanceof QueryFailedError)) return false;
  const driverError = error.driverError as {
    code?: string;
    constraint?: string;
  };
  return (
    driverError.code === '23505' &&
    driverError.constraint === PUBLIC_ID_UNIQUE_CONSTRAINT
  );
};

const stripExtension = (fileName: string): string => {
  const dot = fileName.lastIndexOf('.');
  return dot > 0 ? fileName.slice(0, dot) : fileName;
};

export const partCountFor = (sizeBytes: number): number =>
  Math.ceil(sizeBytes / VIDEO_UPLOAD.PART_SIZE_BYTES);

@Injectable()
export class VideosService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectRepository(Channel)
    private readonly channelRepository: Repository<Channel>,
    private readonly storage: StorageService,
    private readonly processingQueue: VideoProcessingQueue,
  ) {}

  /** Pre-registers the video as a draft and opens a direct-to-storage multipart upload. */
  async createDraftUpload(
    userId: string,
    dto: CreateVideoUploadDto,
  ): Promise<VideoUploadResponseDto> {
    const channel = await this.channelRepository.findOne({
      where: { user_id: userId },
    });
    if (!channel) throw new ChannelNotFoundException();

    const video = await this.insertDraft(channel.id, dto);

    try {
      video.upload_id = await this.storage.createMultipartUpload(
        video.storage_key,
        video.content_type,
      );
      await this.videoRepository.save(video);
    } catch (error) {
      // Compensation: never leave a draft without an upload session.
      await this.videoRepository.delete({ id: video.id });
      throw error;
    }

    const partCount = partCountFor(video.size_bytes);
    const parts = await this.presignParts(
      video,
      Array.from({ length: partCount }, (_, i) => i + 1),
    );

    return {
      id: video.id,
      publicId: video.public_id,
      title: video.title,
      processingStatus: video.processing_status,
      publicationStatus: video.publication_status,
      upload: {
        uploadId: video.upload_id,
        partSize: VIDEO_UPLOAD.PART_SIZE_BYTES,
        partCount,
        ...parts,
      },
    };
  }

  /** Re-issues presigned part URLs (they expire after 1h; 10 GiB uploads may take longer). */
  async refreshUploadParts(
    userId: string,
    publicId: string,
    dto: RefreshUploadPartsDto,
  ): Promise<UploadPartsDto> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (
      video.processing_status !== VideoProcessingStatus.UPLOADING ||
      !video.upload_id
    ) {
      throw new InvalidUploadStateException();
    }

    const partCount = partCountFor(video.size_bytes);
    if (dto.partNumbers.some((partNumber) => partNumber > partCount)) {
      throw new InvalidPartNumberException(partCount);
    }

    return this.presignParts(video, dto.partNumbers);
  }

  /**
   * Completes the multipart upload, verifies the stored size against the declared one
   * (declare-then-verify), persists `processing` and only then enqueues processing.
   * A crash between persist and enqueue is healed by the reconciliation job.
   */
  async completeUpload(
    userId: string,
    publicId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (
      video.processing_status !== VideoProcessingStatus.UPLOADING ||
      !video.upload_id
    ) {
      throw new InvalidUploadStateException();
    }

    try {
      await this.storage.completeMultipartUpload(
        video.storage_key,
        video.upload_id,
        dto.parts,
      );
    } catch (error) {
      if (error instanceof StorageUploadRejectedError) {
        throw new InvalidUploadPartsException(error.reason);
      }
      throw error;
    }

    const storedSize = await this.storage.getObjectSize(video.storage_key);
    if (storedSize !== video.size_bytes) {
      await this.storage.deleteObject(video.storage_key);
      video.upload_id = null;
      video.processing_status = VideoProcessingStatus.FAILED;
      video.failure_reason = VIDEO_FAILURE_REASONS.SIZE_MISMATCH;
      video.processed_at = new Date();
      await this.videoRepository.save(video);
      throw new UploadSizeMismatchException();
    }

    video.upload_id = null;
    video.processing_status = VideoProcessingStatus.PROCESSING;
    await this.videoRepository.save(video);
    await this.processingQueue.enqueueProcessing(video.id);

    return {
      id: video.id,
      publicId: video.public_id,
      processingStatus: video.processing_status,
    };
  }

  /** Ownership-scoped lookup: anything not owned by the caller does not exist. */
  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    if (!PUBLIC_ID_PATTERN.test(publicId)) throw new VideoNotFoundException();

    const video = await this.videoRepository
      .createQueryBuilder('video')
      .innerJoin('video.channel', 'channel')
      .where('video.public_id = :publicId', { publicId })
      .andWhere('channel.user_id = :userId', { userId })
      .getOne();
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  private async insertDraft(
    channelId: string,
    dto: CreateVideoUploadDto,
  ): Promise<Video> {
    const id = randomUUID();
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            id,
            public_id: generatePublicId(),
            channel_id: channelId,
            title: dto.title ?? stripExtension(dto.fileName),
            original_file_name: dto.fileName,
            content_type: dto.contentType,
            size_bytes: dto.sizeBytes,
            storage_key: videoOriginalKey(id),
          }),
        );
      } catch (error) {
        if (
          !isPublicIdCollision(error) ||
          attempt >= VIDEO_UPLOAD.PUBLIC_ID_MAX_ATTEMPTS
        ) {
          throw error;
        }
      }
    }
  }

  private async presignParts(
    video: Video,
    partNumbers: number[],
  ): Promise<UploadPartsDto> {
    const expiresIn = VIDEO_UPLOAD.PRESIGNED_URL_TTL_SECONDS;
    const parts = await this.storage.presignUploadParts(
      video.storage_key,
      video.upload_id as string,
      partNumbers,
      expiresIn,
    );
    return {
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
      parts,
    };
  }
}
