import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { THUMBNAIL } from '../media/media.constants';
import { MediaService } from '../media/media.service';
import { computeThumbnailOffset } from '../media/thumbnail-offset';
import { StorageService } from '../storage/storage.service';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { videoThumbnailKey } from '../videos/videos.constants';
import { VideoMissingError } from './video-processing.errors';

/** Internal presigned GET lifetime for FFmpeg's ranged reads of the original. */
const SOURCE_URL_TTL_SECONDS = 3600;

export type ProcessOutcome = 'ready' | 'skipped';

/**
 * Turns an uploaded original into a ready video: ffprobe metadata + one JPEG
 * thumbnail (phase-03-videos/TD-10, TD-11, TD-12). Idempotent: deterministic
 * keys, and videos not in `processing` are left untouched.
 */
@Injectable()
export class VideoProcessingService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storage: StorageService,
    private readonly media: MediaService,
  ) {}

  async processVideo(videoId: string): Promise<ProcessOutcome> {
    const video = await this.videoRepository.findOneBy({ id: videoId });
    if (!video) throw new VideoMissingError(videoId);
    if (video.processing_status !== VideoProcessingStatus.PROCESSING) {
      return 'skipped';
    }

    // Fails fast (StorageObjectNotFoundError) when the original is gone.
    await this.storage.getObjectSize(video.storage_key);
    const source = await this.storage.presignGetObject(video.storage_key, {
      audience: 'internal',
      expiresIn: SOURCE_URL_TTL_SECONDS,
    });

    const probe = await this.media.probe(source);
    const thumbnail = await this.media.extractThumbnail(
      source,
      computeThumbnailOffset(probe.durationSeconds),
    );
    const thumbnailKey = videoThumbnailKey(video.id);
    await this.storage.putObject(
      thumbnailKey,
      thumbnail,
      THUMBNAIL.CONTENT_TYPE,
    );

    video.duration_seconds = probe.durationSeconds;
    video.width = probe.width;
    video.height = probe.height;
    video.metadata = probe.raw;
    video.thumbnail_key = thumbnailKey;
    video.processing_status = VideoProcessingStatus.READY;
    video.processed_at = new Date();
    video.failure_reason = null;
    await this.videoRepository.save(video);
    return 'ready';
  }

  /** Terminal failure: only a video still in `processing` is moved to `failed`. */
  async markFailed(videoId: string, reason: string): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, processing_status: VideoProcessingStatus.PROCESSING },
      {
        processing_status: VideoProcessingStatus.FAILED,
        failure_reason: reason,
        processed_at: new Date(),
      },
    );
  }
}
