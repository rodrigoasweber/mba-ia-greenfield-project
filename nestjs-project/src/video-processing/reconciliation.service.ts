import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingQueue } from './video-processing.queue';

export interface ReconcileSummary {
  enqueued: number;
  retried: number;
  untouched: number;
}

/**
 * Heals DB/queue drift for videos stuck in `processing` (phase-03-videos/TD-16):
 * the API persists `processing` before enqueueing, so a crash in between leaves
 * a video without a job. A plain re-add is not enough — a job id still present in
 * the failed/completed sets blocks `add` with the same id (library-refs: bullmq).
 */
@Injectable()
export class ReconciliationService {
  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue,
    private readonly processingQueue: VideoProcessingQueue,
  ) {}

  async reconcile(): Promise<ReconcileSummary> {
    const stuck = await this.videoRepository.find({
      select: { id: true },
      where: { processing_status: VideoProcessingStatus.PROCESSING },
    });
    const summary: ReconcileSummary = { enqueued: 0, retried: 0, untouched: 0 };

    for (const { id } of stuck) {
      const job = await this.queue.getJob(id);
      if (!job) {
        await this.processingQueue.enqueueProcessing(id);
        summary.enqueued++;
        continue;
      }

      const state = await job.getState();
      if (state === 'failed') {
        await job.retry('failed');
        summary.retried++;
      } else if (state === 'completed') {
        // Completed job but video not finalized: drop it so the id can be re-added.
        await job.remove();
        await this.processingQueue.enqueueProcessing(id);
        summary.enqueued++;
      } else {
        summary.untouched++;
      }
    }
    return summary;
  }
}
