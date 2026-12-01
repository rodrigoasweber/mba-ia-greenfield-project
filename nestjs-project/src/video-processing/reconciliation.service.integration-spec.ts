import { getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UnrecoverableError, Worker, type Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { seedVideo } from '../test/videos';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { ReconciliationService } from './reconciliation.service';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingModule } from './video-processing.module';
import { VideoProcessingQueue } from './video-processing.queue';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('ReconciliationService (integration — DB + Valkey)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let queue: Queue;
  let reconciliation: ReconciliationService;
  let producer: VideoProcessingQueue;

  beforeAll(async () => {
    // No consumer is registered here: job states only change when a test says so.
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        VideoProcessingModule,
      ],
      providers: [ReconciliationService, VideoMaintenanceScheduler],
    }).compile();
    dataSource = module.get(DataSource);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    reconciliation = module.get(ReconciliationService);
    producer = module.get(VideoProcessingQueue);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  /** Drives one job to the failed set with a throw-away consumer. */
  async function failJob(videoId: string): Promise<void> {
    const worker = new Worker(
      VIDEO_PROCESSING_QUEUE,
      () => Promise.reject(new UnrecoverableError('boom')),
      {
        connection: {
          host: process.env.QUEUE_HOST ?? 'valkey',
          port: Number(process.env.QUEUE_PORT ?? 6379),
        },
        prefix: process.env.QUEUE_PREFIX,
      },
    );
    try {
      const deadline = Date.now() + 10_000;
      while ((await (await queue.getJob(videoId))?.getState()) !== 'failed') {
        if (Date.now() > deadline) throw new Error('job did not fail in time');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } finally {
      await worker.close();
    }
  }

  it('should enqueue a processing video that has no job', async () => {
    // Arrange
    const video = await seedVideo(dataSource);

    // Act
    const summary = await reconciliation.reconcile();

    // Assert
    expect(summary).toEqual({ enqueued: 1, retried: 0, untouched: 0 });
    const job = await queue.getJob(video.id);
    expect(job?.name).toBe('process-video');
    await expect(job?.getState()).resolves.toBe('waiting');
  });

  it('should retry a processing video whose job is in the failed set', async () => {
    // Arrange
    const video = await seedVideo(dataSource);
    await producer.enqueueProcessing(video.id);
    await failJob(video.id);

    // Act
    const summary = await reconciliation.reconcile();

    // Assert
    expect(summary.retried).toBe(1);
    await expect((await queue.getJob(video.id))?.getState()).resolves.toBe(
      'waiting',
    );
  });

  it('should leave a waiting job alone', async () => {
    const video = await seedVideo(dataSource);
    await producer.enqueueProcessing(video.id);

    const summary = await reconciliation.reconcile();

    expect(summary).toEqual({ enqueued: 0, retried: 0, untouched: 1 });
    await expect(queue.getJobCountByTypes('waiting')).resolves.toBe(1);
  });

  it('should ignore videos that are not processing', async () => {
    await seedVideo(dataSource, {
      processing_status: VideoProcessingStatus.READY,
    });

    const summary = await reconciliation.reconcile();

    expect(summary).toEqual({ enqueued: 0, retried: 0, untouched: 0 });
  });

  it('should register each maintenance scheduler exactly once across restarts', async () => {
    const scheduler = module.get(VideoMaintenanceScheduler);

    await scheduler.registerSchedulers();
    await scheduler.registerSchedulers();

    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((s) => s.key).sort()).toEqual([
      'reconcile-processing',
      'sweep-abandoned-uploads',
    ]);
    expect(schedulers.every((s) => s.every === 600000)).toBe(true);
  });
});
