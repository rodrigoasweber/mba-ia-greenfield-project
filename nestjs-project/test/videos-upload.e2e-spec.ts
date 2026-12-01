import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  createAuthenticatedUser,
  createE2EApp,
  resetThrottler,
  type AuthenticatedUser,
} from '../src/test/e2e';
import {
  Video,
  VideoProcessingStatus,
} from '../src/videos/entities/video.entity';

const errorOf = (res: request.Response): string =>
  (res.body as { error: string }).error;

interface UploadResponse {
  id: string;
  publicId: string;
  title: string;
  processingStatus: string;
  publicationStatus: string;
  upload: {
    uploadId: string;
    partSize: number;
    partCount: number;
    expiresAt: string;
    parts: { partNumber: number; url: string }[];
  };
}

describe('videos-upload', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let userA: AuthenticatedUser;
  const publicHost = () =>
    new URL(process.env.STORAGE_PUBLIC_ENDPOINT ?? '').host;

  beforeAll(async () => {
    app = await createE2EApp();
    dataSource = app.get(DataSource);
    videos = dataSource.getRepository(Video);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    resetThrottler(app);
    userA = await createAuthenticatedUser(app, 'owner@example.com');
  }, 30_000);

  const createVideo = (token: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  // 1. POST /videos — pré-cadastro do rascunho

  test('creates-draft-upload-for-10gib-file', async () => {
    const res = await createVideo(userA.accessToken, {
      fileName: 'aula.mp4',
      sizeBytes: 10737418240,
      contentType: 'video/mp4',
    }).expect(201);
    const body = res.body as UploadResponse;

    expect(body.publicId).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(body).toMatchObject({
      title: 'aula',
      processingStatus: 'uploading',
      publicationStatus: 'draft',
    });
    expect(body.upload.partSize).toBe(67108864);
    expect(body.upload.partCount).toBe(160);
    expect(body.upload.parts.map((p) => p.partNumber)).toEqual(
      Array.from({ length: 160 }, (_, i) => i + 1),
    );
    for (const part of body.upload.parts) {
      const url = new URL(part.url);
      expect(url.host).toBe(publicHost());
      expect(url.searchParams.get('X-Amz-Expires')).toBe('3600');
    }

    const stored = await videos.findOneByOrFail({ id: body.id });
    expect(stored.channel_id).toBe(userA.channelId);
    expect(stored.processing_status).toBe(VideoProcessingStatus.UPLOADING);
    expect(stored.publication_status).toBe('draft');
    expect(stored.size_bytes).toBe(10737418240);
    expect(stored.storage_key).toBe(`videos/${body.id}/original`);
    expect(stored.upload_id).not.toBeNull();
  });

  test('uses-explicit-title-when-provided', async () => {
    const res = await createVideo(userA.accessToken, {
      title: 'Minha aula',
      fileName: 'aula.mp4',
      sizeBytes: 1048576,
      contentType: 'video/mp4',
    }).expect(201);
    const body = res.body as UploadResponse;

    expect(body.title).toBe('Minha aula');
    expect(body.upload.partCount).toBe(1);
    expect(body.upload.parts).toHaveLength(1);
  });

  test('rejects-invalid-size-or-content-type', async () => {
    const valid = {
      fileName: 'aula.mp4',
      sizeBytes: 1048576,
      contentType: 'video/mp4',
    };

    const tooBig = await createVideo(userA.accessToken, {
      ...valid,
      sizeBytes: 10737418241,
    }).expect(400);
    expect(errorOf(tooBig)).toBe('VALIDATION_ERROR');

    const notVideo = await createVideo(userA.accessToken, {
      ...valid,
      contentType: 'image/png',
    }).expect(400);
    expect(errorOf(notVideo)).toBe('VALIDATION_ERROR');

    const noFileName = await createVideo(userA.accessToken, {
      sizeBytes: 1048576,
      contentType: 'video/mp4',
    }).expect(400);
    expect(errorOf(noFileName)).toBe('VALIDATION_ERROR');

    await expect(videos.count()).resolves.toBe(0);
  });

  test('rejects-unauthenticated-request', async () => {
    await request(app.getHttpServer())
      .post('/videos')
      .send({
        fileName: 'aula.mp4',
        sizeBytes: 1048576,
        contentType: 'video/mp4',
      })
      .expect(401);

    await expect(videos.count()).resolves.toBe(0);
  });

  // 2. POST /videos/:publicId/upload/parts — reemissão de URLs

  describe('with an existing draft', () => {
    let draft: UploadResponse;

    beforeEach(async () => {
      const res = await createVideo(userA.accessToken, {
        fileName: 'aula.mp4',
        sizeBytes: 134217728,
        contentType: 'video/mp4',
      }).expect(201);
      draft = res.body as UploadResponse;
    }, 30_000);

    const refresh = (token: string, publicId: string, partNumbers: number[]) =>
      request(app.getHttpServer())
        .post(`/videos/${publicId}/upload/parts`)
        .set('Authorization', `Bearer ${token}`)
        .send({ partNumbers });

    test('reissues-part-urls-for-owner', async () => {
      const before = Date.now();

      const res = await refresh(userA.accessToken, draft.publicId, [2]).expect(
        200,
      );
      const body = res.body as UploadResponse['upload'];

      expect(body.parts).toHaveLength(1);
      expect(body.parts[0].partNumber).toBe(2);
      expect(new URL(body.parts[0].url).host).toBe(publicHost());
      const expiresIn = new Date(body.expiresAt).getTime() - before;
      expect(expiresIn).toBeGreaterThan(3590 * 1000);
      expect(expiresIn).toBeLessThanOrEqual(3610 * 1000);
    });

    test('rejects-part-number-out-of-range', async () => {
      const res = await refresh(userA.accessToken, draft.publicId, [3]).expect(
        400,
      );

      expect(errorOf(res)).toBe('VALIDATION_ERROR');
    });

    test('hides-video-from-other-user', async () => {
      const userB = await createAuthenticatedUser(app, 'other@example.com');

      const asOther = await refresh(
        userB.accessToken,
        draft.publicId,
        [1],
      ).expect(404);
      expect(errorOf(asOther)).toBe('VIDEO_NOT_FOUND');

      const unknown = await refresh(
        userA.accessToken,
        'AAAAAAAAAAA',
        [1],
      ).expect(404);
      expect(errorOf(unknown)).toBe('VIDEO_NOT_FOUND');
    });

    test('rejects-refresh-when-not-uploading', async () => {
      await videos.update(
        { id: draft.id },
        { processing_status: VideoProcessingStatus.PROCESSING },
      );

      const res = await refresh(userA.accessToken, draft.publicId, [1]).expect(
        409,
      );

      expect(errorOf(res)).toBe('INVALID_UPLOAD_STATE');
    });
  });
});
