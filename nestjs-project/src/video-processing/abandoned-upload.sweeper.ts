import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThan, Repository } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { VIDEO_FAILURE_REASONS } from '../videos/videos.constants';
import { VIDEO_MAINTENANCE } from './video-processing.constants';

/**
 * Closes uploads that never completed (phase-03-videos/TD-05 revision): after 24h
 * in `uploading` the multipart upload is aborted (frees its parts in storage) and
 * the draft is marked `failed`.
 */
@Injectable()
export class AbandonedUploadSweeper {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
  ) {}

  async sweep(now: Date = new Date()): Promise<number> {
    const threshold = new Date(
      now.getTime() - VIDEO_MAINTENANCE.ABANDONED_UPLOAD_AFTER_MS,
    );
    const abandoned = await this.videoRepository.find({
      where: {
        processing_status: VideoProcessingStatus.UPLOADING,
        updated_at: LessThan(threshold),
      },
    });

    for (const video of abandoned) {
      if (video.upload_id) {
        await this.storage.abortMultipartUpload(
          video.storage_key,
          video.upload_id,
        );
      }
      video.upload_id = null;
      video.processing_status = VideoProcessingStatus.FAILED;
      video.failure_reason = VIDEO_FAILURE_REASONS.UPLOAD_ABANDONED;
      video.processed_at = now;
      await this.videoRepository.save(video);
    }
    return abandoned.length;
  }
}
