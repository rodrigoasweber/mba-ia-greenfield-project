import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageObjectNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { createTempDir, generateTestClip, removeTempDir } from '../test/media';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { WorkerModule } from '../worker.module';
import { VIDEO_PROCESSING_QUEUE } from './video-processing.constants';
import { VideoProcessingQueue } from './video-processing.queue';
import { VideoProcessingService } from './video-processing.service';

describe('VideoProcessor (integration — real worker, DB, MinIO, FFmpeg)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let producer: VideoProcessingQueue;
  let queue: Queue;
  let dir: string;
  let clip: Buffer;

  beforeAll(async () => {
    dir = await createTempDir();
    clip = await readFile(
      await generateTestClip(dir, { width: 1920, height: 1080, seconds: 3 }),
    );
    module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init(); // starts the BullMQ worker on the test prefix
    dataSource = module.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    producer = module.get(VideoProcessingQueue);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // The maintenance schedulers registered at bootstrap are covered by their own
    // suite; drop them and let any in-flight run finish before wiping the queue.
    await queue.removeJobScheduler('reconcile-processing');
    await queue.removeJobScheduler('sweep-abandoned-uploads');
    const deadline = Date.now() + 15_000;
    while ((await queue.getActiveCount()) > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, 60_000);

  afterAll(async () => {
    await module?.close();
    await removeTempDir(dir);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  async function createProcessingVideo(
    original: Buffer | null,
  ): Promise<Video> {
    const user = await dataSource.getRepository(User).save({
      email: `worker_${randomUUID()}@example.com`,
      password: 'hashed',
      is_confirmed: true,
    });
    const channel = await dataSource.getRepository(Channel).save({
      name: 'Worker channel',
      nickname: `worker_${randomUUID().slice(0, 8)}`,
      user_id: user.id,
    });
    const id = randomUUID();
    const video = await videos.save(
      videos.create({
        id,
        public_id: generatePublicId(),
        channel_id: channel.id,
        title: 'clip',
        original_file_name: 'clip.mp4',
        content_type: 'video/mp4',
        size_bytes: original?.length ?? 1,
        storage_key: `videos/${id}/original`,
        processing_status: VideoProcessingStatus.PROCESSING,
      }),
    );
    if (original) {
      await storage.putObject(video.storage_key, original, 'video/mp4');
    }
    return video;
  }

  async function waitForTerminalStatus(id: string): Promise<Video> {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const video = await videos.findOneByOrFail({ id });
      if (video.processing_status !== VideoProcessingStatus.PROCESSING) {
        return video;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new Error(`Video ${id} did not leave processing in time`);
  }

  it('should turn a valid upload into a ready video with metadata and thumbnail', async () => {
    // Arrange
    const video = await createProcessingVideo(clip);

    // Act
    await producer.enqueueProcessing(video.id);
    const processed = await waitForTerminalStatus(video.id);

    // Assert
    expect(processed.processing_status).toBe(VideoProcessingStatus.READY);
    expect(processed.duration_seconds).toBeCloseTo(3, 0);
    expect(processed.width).toBe(1920);
    expect(processed.height).toBe(1080);
    expect(processed.metadata).toHaveProperty('streams');
    expect(processed.processed_at).toBeInstanceOf(Date);
    expect(processed.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
    await expect(
      storage.getObjectSize(`videos/${video.id}/thumbnail.jpg`),
    ).resolves.toBeGreaterThan(0);
  }, 60_000);

  it('should fail an invalid upload on the first attempt with a reason', async () => {
    // Arrange
    const video = await createProcessingVideo(Buffer.from('not a video'));

    // Act
    await producer.enqueueProcessing(video.id);
    const processed = await waitForTerminalStatus(video.id);

    // Assert
    expect(processed.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(processed.failure_reason).toMatch(/ffprobe|video stream|duration/);
    const job = await queue.getJob(video.id);
    expect(job?.attemptsMade).toBe(1);
    await expect(
      storage.getObjectSize(`videos/${video.id}/thumbnail.jpg`),
    ).rejects.toBeInstanceOf(StorageObjectNotFoundError);
  }, 60_000);

  it('should fail fast when the original object is missing', async () => {
    const video = await createProcessingVideo(null);

    await producer.enqueueProcessing(video.id);
    const processed = await waitForTerminalStatus(video.id);

    expect(processed.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(processed.failure_reason).toContain('Object not found');
  }, 60_000);

  it('should leave an already ready video untouched when processed again', async () => {
    // Arrange
    const video = await createProcessingVideo(clip);
    const service = module.get(VideoProcessingService);
    await service.processVideo(video.id);
    const before = await videos.findOneByOrFail({ id: video.id });

    // Act
    const outcome = await service.processVideo(video.id);

    // Assert
    expect(outcome).toBe('skipped');
    const after = await videos.findOneByOrFail({ id: video.id });
    expect(after.updated_at).toEqual(before.updated_at);
    expect(after.processed_at).toEqual(before.processed_at);
  }, 60_000);

  it('should write a thumbnail that is a JPEG', async () => {
    const video = await createProcessingVideo(clip);

    await module.get(VideoProcessingService).processVideo(video.id);

    const url = await storage.presignGetObject(
      `videos/${video.id}/thumbnail.jpg`,
      { audience: 'internal', expiresIn: 60 },
    );
    const response = await fetch(url);
    expect(response.headers.get('content-type')).toBe('image/jpeg');
    const file = join(dir, `${video.id}.jpg`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
  }, 60_000);
});
