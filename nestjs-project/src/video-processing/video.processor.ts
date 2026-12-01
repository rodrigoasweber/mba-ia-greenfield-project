import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { UnrecoverableError, type Job } from 'bullmq';
import { MediaProbeError } from '../media/media.errors';
import { StorageObjectNotFoundError } from '../storage/storage.errors';
import {
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './video-processing.constants';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';
import { ReconciliationService } from './reconciliation.service';
import { VideoMissingError } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';

/** Errors that retrying cannot fix (phase-03-videos/TD-16 revision). */
const isPermanent = (error: unknown): boolean =>
  error instanceof MediaProbeError ||
  error instanceof StorageObjectNotFoundError ||
  error instanceof VideoMissingError;

/**
 * Consumer of the `video-processing` queue. Registered only in the worker app
 * (phase-03-videos/TD-09) — the API process only produces jobs.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly processing: VideoProcessingService,
    private readonly reconciliation: ReconciliationService,
    private readonly sweeper: AbandonedUploadSweeper,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case VIDEO_JOBS.PROCESS:
        return this.runPermanentAware(() =>
          this.processing.processVideo(
            (job.data as ProcessVideoJobData).videoId,
          ),
        );
      case VIDEO_JOBS.RECONCILE:
        return this.reconciliation.reconcile();
      case VIDEO_JOBS.SWEEP_ABANDONED_UPLOADS:
        return this.sweeper.sweep();
      default:
        throw new UnrecoverableError(`Unknown job ${job.name}`);
    }
  }

  /**
   * Records the terminal outcome once retries are exhausted or the error is
   * permanent. Runs outside the request lifecycle: log, never rethrow.
   */
  @OnWorkerEvent('failed')
  async onFailed(job: Job | undefined, error: Error): Promise<void> {
    if (!job || job.name !== VIDEO_JOBS.PROCESS) return;
    const attempts = job.opts.attempts ?? 1;
    const isFinal =
      error instanceof UnrecoverableError || job.attemptsMade >= attempts;
    if (!isFinal) return;

    const { videoId } = job.data as ProcessVideoJobData;
    try {
      await this.processing.markFailed(videoId, error.message);
      this.logger.warn(`Video ${videoId} failed: ${error.message}`);
    } catch (markError) {
      this.logger.error(
        `Could not mark video ${videoId} as failed`,
        (markError as Error).stack,
      );
    }
  }

  /** Worker-level errors (connection loss, lost job locks): log instead of crashing. */
  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Worker error: ${error.message}`, error.stack);
  }

  private async runPermanentAware<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (isPermanent(error)) {
        throw new UnrecoverableError((error as Error).message);
      }
      throw error;
    }
  }
}
