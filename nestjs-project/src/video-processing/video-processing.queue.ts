import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';

/** Producer side of the `video-processing` queue (used by the API and the reconciler). */
@Injectable()
export class VideoProcessingQueue {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue,
  ) {}

  /** Idempotent while the job exists: `jobId = videoId` makes re-adds a no-op. */
  async enqueueProcessing(videoId: string): Promise<void> {
    const data: ProcessVideoJobData = { videoId };
    await this.queue.add(VIDEO_JOBS.PROCESS, data, {
      ...PROCESS_VIDEO_JOB_OPTIONS,
      jobId: videoId,
    });
  }
}
