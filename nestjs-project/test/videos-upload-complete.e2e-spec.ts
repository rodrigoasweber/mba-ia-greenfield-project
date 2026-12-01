import { getQueueToken } from '@nestjs/bullmq';
import type { INestApplication } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageObjectNotFoundError } from '../src/storage/storage.errors';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createAuthenticatedUser,
  createE2EApp,
  resetThrottler,
  type AuthenticatedUser,
} from '../src/test/e2e';
import { putPresignedPart } from '../src/test/storage';
import { VIDEO_PROCESSING_QUEUE } from '../src/video-processing/video-processing.constants';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';

const errorOf = (res: request.Response): string =>
  (res.body as { error: string }).error;

interface Draft {
  id: string;
  publicId: string;
  upload: { parts: { partNumber: number; url: string }[] };
}

describe('videos-upload-complete', () => {
  let app: INestApplication<App>;
  let videos: Repository<Video>;
  let queue: Queue;
  let storage: StorageService;
  let userA: AuthenticatedUser;
  let draft: Draft;
  let eTag: string;

  beforeAll(async () => {
    app = await createE2EApp();
    videos = app.get(DataSource).getRepository(Video);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = app.get(StorageService);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  async function createUploadedDraft(
    token: string,
    declaredSize: number,
    actualSize: number,
  ): Promise<{ draft: Draft; eTag: string }> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fileName: 'aula.mp4',
        sizeBytes: declaredSize,
        contentType: 'video/mp4',
      })
      .expect(201);
    const created = res.body as Draft;
    const partETag = await putPresignedPart(
      created.upload.parts[0].url,
      Buffer.alloc(actualSize, 7),
    );
    return { draft: created, eTag: partETag };
  }

  beforeEach(async () => {
    await cleanAllTables(app.get(DataSource));
    await queue.obliterate({ force: true });
    resetThrottler(app);
    userA = await createAuthenticatedUser(app, 'owner@example.com');
    ({ draft, eTag } = await createUploadedDraft(
      userA.accessToken,
      1048576,
      1048576,
    ));
  }, 30_000);

  const complete = (token: string, publicId: string, body: unknown) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/upload/complete`)
      .set('Authorization', `Bearer ${token}`)
      .send(body as object);

  // 1. Conclusão bem-sucedida e idempotência

  test('completes-upload-and-enqueues-processing', async () => {
    const res = await complete(userA.accessToken, draft.publicId, {
      parts: [{ partNumber: 1, eTag }],
    }).expect(202);

    expect(res.body).toEqual({
      id: draft.id,
      publicId: draft.publicId,
      processingStatus: 'processing',
    });
    const stored = await videos.findOneByOrFail({ id: draft.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.PROCESSING);
    expect(stored.upload_id).toBeNull();
    const job = await queue.getJob(draft.id);
    expect(job?.name).toBe('process-video');
    expect(job?.data).toEqual({ videoId: draft.id });
    expect(job?.opts.attempts).toBe(3);
  });

  test('rejects-second-completion-without-duplicate-job', async () => {
    const body = { parts: [{ partNumber: 1, eTag }] };
    await complete(userA.accessToken, draft.publicId, body).expect(202);

    const second = await complete(
      userA.accessToken,
      draft.publicId,
      body,
    ).expect(409);

    expect(errorOf(second)).toBe('INVALID_UPLOAD_STATE');
    const jobs = await queue.getJobs(['waiting', 'active', 'delayed']);
    expect(
      jobs.filter((j) => (j.data as { videoId: string }).videoId === draft.id),
    ).toHaveLength(1);
  });

  // 2. Falhas de conclusão

  test('rejects-tampered-etag', async () => {
    const res = await complete(userA.accessToken, draft.publicId, {
      parts: [{ partNumber: 1, eTag: '"00000000000000000000000000000000"' }],
    }).expect(400);

    expect(errorOf(res)).toBe('INVALID_UPLOAD_PARTS');
    const stored = await videos.findOneByOrFail({ id: draft.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.UPLOADING);
  });

  test('fails-video-on-size-mismatch', async () => {
    const mismatched = await createUploadedDraft(
      userA.accessToken,
      2097152,
      1048576,
    );

    const res = await complete(userA.accessToken, mismatched.draft.publicId, {
      parts: [{ partNumber: 1, eTag: mismatched.eTag }],
    }).expect(422);

    expect(errorOf(res)).toBe('UPLOAD_SIZE_MISMATCH');
    const stored = await videos.findOneByOrFail({ id: mismatched.draft.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(stored.failure_reason).not.toBeNull();
    expect(stored.processed_at).not.toBeNull();
    await expect(
      storage.getObjectSize(`videos/${mismatched.draft.id}/original`),
    ).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    await expect(queue.getJob(mismatched.draft.id)).resolves.toBeUndefined();
  });

  test('hides-video-from-other-user', async () => {
    const userB = await createAuthenticatedUser(app, 'other@example.com');

    const res = await complete(userB.accessToken, draft.publicId, {
      parts: [{ partNumber: 1, eTag }],
    }).expect(404);

    expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    const stored = await videos.findOneByOrFail({ id: draft.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.UPLOADING);
  });

  test('rejects-invalid-body', async () => {
    const res = await complete(userA.accessToken, draft.publicId, {
      parts: [],
    }).expect(400);

    expect(errorOf(res)).toBe('VALIDATION_ERROR');
  });
});
