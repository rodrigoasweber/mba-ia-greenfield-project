import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import {
  VIDEO_JOBS,
  VIDEO_MAINTENANCE,
  VIDEO_PROCESSING_QUEUE,
} from './video-processing.constants';
import { ReconciliationService } from './reconciliation.service';

/**
 * Registers the periodic maintenance jobs when the worker starts and runs one
 * immediate reconciliation (TD-16 revision). `upsertJobScheduler` is idempotent,
 * so restarts never duplicate schedulers.
 */
@Injectable()
export class VideoMaintenanceScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(VideoMaintenanceScheduler.name);

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue,
    private readonly reconciliation: ReconciliationService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.registerSchedulers();
    try {
      const summary = await this.reconciliation.reconcile();
      this.logger.log(`Startup reconciliation: ${JSON.stringify(summary)}`);
    } catch (error) {
      // Background task: log, the 10-minute scheduler retries it.
      this.logger.error(
        'Startup reconciliation failed',
        (error as Error).stack,
      );
    }
  }

  async registerSchedulers(): Promise<void> {
    await this.queue.upsertJobScheduler(
      VIDEO_JOBS.RECONCILE,
      { every: VIDEO_MAINTENANCE.INTERVAL_MS },
      { name: VIDEO_JOBS.RECONCILE },
    );
    await this.queue.upsertJobScheduler(
      VIDEO_JOBS.SWEEP_ABANDONED_UPLOADS,
      { every: VIDEO_MAINTENANCE.INTERVAL_MS },
      { name: VIDEO_JOBS.SWEEP_ABANDONED_UPLOADS },
    );
  }
}
