import { readFile } from 'node:fs/promises';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createAuthenticatedUser,
  createE2EApp,
  resetThrottler,
  type AuthenticatedUser,
} from '../src/test/e2e';
import {
  createTempDir,
  generateTestClip,
  removeTempDir,
} from '../src/test/media';
import { putPresignedPart } from '../src/test/storage';
import {
  VIDEO_JOBS,
  VIDEO_PROCESSING_QUEUE,
} from '../src/video-processing/video-processing.constants';
import { WorkerModule } from '../src/worker.module';

interface UploadResponse {
  id: string;
  publicId: string;
  upload: { partCount: number; parts: { partNumber: number; url: string }[] };
}

interface VideoDetails {
  id: string;
  processingStatus: string;
  failureReason: string | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
}

const POLL_TIMEOUT_MS = 60_000;

/**
 * Full pipeline: API (HTTP) → direct-to-storage upload → complete → queue →
 * in-process worker (FFmpeg) → ready → presigned stream/download.
 */
describe('videos-pipeline', () => {
  let app: INestApplication<App>;
  let worker: TestingModule;
  let dataSource: DataSource;
  let queue: Queue;
  let user: AuthenticatedUser;
  let dir: string;
  let clip: Buffer;

  beforeAll(async () => {
    dir = await createTempDir();
    clip = await readFile(
      await generateTestClip(dir, { width: 1280, height: 720, seconds: 4 }),
    );
    app = await createE2EApp();
    dataSource = app.get(DataSource);

    worker = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await worker.init(); // starts the BullMQ consumer on the test queue prefix
    queue = worker.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // Maintenance schedulers have their own suite; keep this queue to process jobs only.
    await queue.removeJobScheduler(VIDEO_JOBS.RECONCILE);
    await queue.removeJobScheduler(VIDEO_JOBS.SWEEP_ABANDONED_UPLOADS);
  }, 120_000);

  afterAll(async () => {
    await worker?.close();
    await app?.close();
    await removeTempDir(dir);
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    resetThrottler(app);
    user = await createAuthenticatedUser(app, 'pipeline@example.com');
  }, 30_000);

  const api = () => request(app.getHttpServer());
  const auth = () => `Bearer ${user.accessToken}`;

  async function waitUntilSettled(publicId: string): Promise<VideoDetails> {
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    for (;;) {
      const res = await api()
        .get(`/videos/${publicId}`)
        .set('Authorization', auth())
        .expect(200);
      const details = res.body as VideoDetails;
      if (details.processingStatus !== 'processing') return details;
      if (Date.now() > deadline) throw new Error('video never left processing');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  test('uploads-processes-and-plays-a-video-end-to-end', async () => {
    // 1. Draft + direct-to-storage upload (bytes never reach the API)
    const draft = (
      await api()
        .post('/videos')
        .set('Authorization', auth())
        .send({
          fileName: 'pipeline.mp4',
          sizeBytes: clip.length,
          contentType: 'video/mp4',
        })
        .expect(201)
    ).body as UploadResponse;
    expect(draft.upload.partCount).toBe(1);
    const eTag = await putPresignedPart(draft.upload.parts[0].url, clip);

    // 2. Complete → processing, job enqueued
    await api()
      .post(`/videos/${draft.publicId}/upload/complete`)
      .set('Authorization', auth())
      .send({ parts: [{ partNumber: 1, eTag }] })
      .expect(202);

    // 3. The worker extracts metadata and the thumbnail
    const details = await waitUntilSettled(draft.publicId);
    expect(details).toMatchObject({
      id: draft.id,
      processingStatus: 'ready',
      failureReason: null,
      width: 1280,
      height: 720,
    });
    expect(details.durationSeconds).toBeCloseTo(4, 0);
    const thumbnail = await fetch(details.thumbnailUrl as string);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    await thumbnail.arrayBuffer();

    // 4. Streaming honours Range requests
    const stream = await api()
      .get(`/videos/${draft.publicId}/stream`)
      .set('Authorization', auth())
      .expect(200);
    const media = await fetch((stream.body as { url: string }).url, {
      headers: { Range: 'bytes=0-1023' },
    });
    expect(media.status).toBe(206);
    expect(media.headers.get('content-range')).toBe(
      `bytes 0-1023/${clip.length}`,
    );
    await media.arrayBuffer();

    // 5. Download is served as an attachment with the original name
    const download = await api()
      .get(`/videos/${draft.publicId}/download`)
      .set('Authorization', auth())
      .expect(200);
    const file = await fetch((download.body as { url: string }).url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toContain(
      'attachment; filename="pipeline.mp4"',
    );
    expect(Buffer.from(await file.arrayBuffer()).equals(clip)).toBe(true);
  }, 120_000);
});
