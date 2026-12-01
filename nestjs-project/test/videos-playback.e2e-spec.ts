import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { StorageService } from '../src/storage/storage.service';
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
import { generatePublicId } from '../src/videos/public-id.util';
import {
  videoOriginalKey,
  videoThumbnailKey,
} from '../src/videos/videos.constants';

const errorOf = (res: request.Response): string =>
  (res.body as { error: string }).error;

interface VideoDetails {
  id: string;
  publicId: string;
  processingStatus: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  thumbnailUrl: string | null;
}

interface PlaybackUrl {
  url: string;
  expiresAt: string;
}

const CLIP_SIZE = 2048;

describe('videos-playback', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let userA: AuthenticatedUser;
  let userB: AuthenticatedUser;
  let readyVideo: Video;

  beforeAll(async () => {
    app = await createE2EApp();
    dataSource = app.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = app.get(StorageService);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    resetThrottler(app);
    userA = await createAuthenticatedUser(app, 'owner@example.com');
    userB = await createAuthenticatedUser(app, 'stranger@example.com');
    readyVideo = await seedReadyVideo(userA.channelId);
  }, 30_000);

  /** A processed video whose original and thumbnail really exist in storage. */
  async function seedReadyVideo(channelId: string): Promise<Video> {
    const id = randomUUID();
    await storage.putObject(
      videoOriginalKey(id),
      Buffer.alloc(CLIP_SIZE, 7),
      'video/mp4',
    );
    await storage.putObject(
      videoThumbnailKey(id),
      Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      'image/jpeg',
    );
    return videos.save(
      videos.create({
        id,
        public_id: generatePublicId(),
        channel_id: channelId,
        title: 'aula',
        original_file_name: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: CLIP_SIZE,
        storage_key: videoOriginalKey(id),
        thumbnail_key: videoThumbnailKey(id),
        processing_status: VideoProcessingStatus.READY,
        duration_seconds: 5,
        width: 1280,
        height: 720,
        processed_at: new Date(),
      }),
    );
  }

  const get = (path: string, token?: string) => {
    const req = request(app.getHttpServer()).get(path);
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };

  const createDraft = (token: string) =>
    request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send({
        fileName: 'rascunho.mp4',
        sizeBytes: 1024,
        contentType: 'video/mp4',
      })
      .expect(201);

  // 1. Leitura do vídeo

  test('returns-video-details-to-owner', async () => {
    const res = await get(
      `/videos/${readyVideo.public_id}`,
      userA.accessToken,
    ).expect(200);
    const body = res.body as VideoDetails;

    expect(body).toMatchObject({
      publicId: readyVideo.public_id,
      processingStatus: 'ready',
      durationSeconds: 5,
      width: 1280,
      height: 720,
    });
    const thumbnailUrl = new URL(body.thumbnailUrl as string);
    expect(thumbnailUrl.host).toBe(
      new URL(process.env.STORAGE_PUBLIC_ENDPOINT ?? '').host,
    );
    const thumbnail = await fetch(thumbnailUrl);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');
    await thumbnail.arrayBuffer();
  });

  test('returns-null-thumbnail-before-processing', async () => {
    const draft = await createDraft(userA.accessToken);
    const { publicId } = draft.body as { publicId: string };

    const res = await get(`/videos/${publicId}`, userA.accessToken).expect(200);

    expect(res.body).toMatchObject({
      processingStatus: 'uploading',
      thumbnailUrl: null,
      durationSeconds: null,
    });
  });

  // 2. Streaming e download

  test('streams-ready-video-with-range-support', async () => {
    const res = await get(
      `/videos/${readyVideo.public_id}/stream`,
      userA.accessToken,
    ).expect(200);
    const { url, expiresAt } = res.body as PlaybackUrl;
    expect(Number.isNaN(Date.parse(expiresAt))).toBe(false);

    const media = await fetch(url, { headers: { Range: 'bytes=0-1023' } });

    expect(media.status).toBe(206);
    expect(media.headers.get('content-range')).toBe(
      `bytes 0-1023/${CLIP_SIZE}`,
    );
    expect((await media.arrayBuffer()).byteLength).toBe(1024);
  });

  test('downloads-ready-video-as-attachment', async () => {
    const res = await get(
      `/videos/${readyVideo.public_id}/download`,
      userA.accessToken,
    ).expect(200);
    const { url, expiresAt } = res.body as PlaybackUrl;
    expect(Number.isNaN(Date.parse(expiresAt))).toBe(false);

    const file = await fetch(url);

    expect(file.status).toBe(200);
    const disposition = file.headers.get('content-disposition');
    expect(disposition).toContain('attachment');
    expect(disposition).toContain('filename="aula.mp4"');
    await file.arrayBuffer();
  });

  test('rejects-stream-and-download-when-not-ready', async () => {
    for (const status of [
      VideoProcessingStatus.UPLOADING,
      VideoProcessingStatus.PROCESSING,
      VideoProcessingStatus.FAILED,
    ]) {
      await videos.update({ id: readyVideo.id }, { processing_status: status });

      for (const action of ['stream', 'download']) {
        const res = await get(
          `/videos/${readyVideo.public_id}/${action}`,
          userA.accessToken,
        ).expect(409);
        expect(errorOf(res)).toBe('VIDEO_NOT_READY');
      }
    }
  });

  // 3. Isolamento e unicidade

  test('hides-video-from-other-user-and-unknown-ids', async () => {
    for (const suffix of ['', '/stream', '/download']) {
      const res = await get(
        `/videos/${readyVideo.public_id}${suffix}`,
        userB.accessToken,
      ).expect(404);
      expect(errorOf(res)).toBe('VIDEO_NOT_FOUND');
    }

    const unknown = await get('/videos/AAAAAAAAAAA', userA.accessToken).expect(
      404,
    );
    expect(errorOf(unknown)).toBe('VIDEO_NOT_FOUND');

    await get(`/videos/${readyVideo.public_id}`).expect(401);
  });

  test('issues-distinct-public-ids', async () => {
    const drafts: { id: string; publicId: string }[] = [];
    for (let i = 0; i < 20; i++) {
      // The inherited global throttler allows 10 req/min per route; this scenario is about ids, not rate limits.
      resetThrottler(app);
      drafts.push(
        (await createDraft(userA.accessToken)).body as {
          id: string;
          publicId: string;
        },
      );
    }

    expect(new Set(drafts.map((d) => d.publicId)).size).toBe(20);
    for (const draft of drafts.slice(0, 2)) {
      const res = await get(
        `/videos/${draft.publicId}`,
        userA.accessToken,
      ).expect(200);
      expect((res.body as VideoDetails).id).toBe(draft.id);
    }
  });
});
