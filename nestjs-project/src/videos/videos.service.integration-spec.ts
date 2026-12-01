import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import {
  putPresignedPart,
  useInternalStorageEndpointForClients,
} from '../test/storage';
import { StorageObjectNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import { VIDEO_PROCESSING_QUEUE } from '../video-processing/video-processing.constants';
import { User } from '../users/entities/user.entity';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './entities/video.entity';
import { seedVideo } from '../test/videos';
import {
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let queue: Queue;
  let storage: StorageService;

  beforeAll(async () => {
    useInternalStorageEndpointForClients();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        VideosModule,
      ],
    }).compile();
    await module.init();

    service = module.get(VideosService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
  });

  let counter = 0;
  async function createUserWithChannel(): Promise<string> {
    const n = ++counter;
    const user = await dataSource.getRepository(User).save({
      email: `videos_service_${n}@example.com`,
      password: 'hashed',
      is_confirmed: true,
    });
    await dataSource.getRepository(Channel).save({
      name: `Channel ${n}`,
      nickname: `videos_service_${n}`,
      user_id: user.id,
    });
    return user.id;
  }

  const dto = {
    fileName: 'aula.mp4',
    sizeBytes: 100 * 1024 * 1024,
    contentType: 'video/mp4',
  };

  describe('createDraftUpload', () => {
    it('should persist an uploading draft with an open multipart upload', async () => {
      // Arrange
      const userId = await createUserWithChannel();

      // Act
      const result = await service.createDraftUpload(userId, dto);

      // Assert
      const stored = await videoRepository.findOneByOrFail({ id: result.id });
      expect(stored).toMatchObject({
        public_id: result.publicId,
        title: 'aula',
        processing_status: VideoProcessingStatus.UPLOADING,
        publication_status: VideoPublicationStatus.DRAFT,
        storage_key: `videos/${result.id}/original`,
        size_bytes: dto.sizeBytes,
      });
      expect(stored.upload_id).toBe(result.upload.uploadId);
    });

    it('should sign part URLs on the client-facing storage host', async () => {
      const userId = await createUserWithChannel();

      const result = await service.createDraftUpload(userId, dto);

      const publicHost = new URL(process.env.STORAGE_PUBLIC_ENDPOINT ?? '')
        .host;
      expect(result.upload.parts).toHaveLength(2);
      for (const part of result.upload.parts) {
        const url = new URL(part.url);
        expect(url.host).toBe(publicHost);
        expect(url.searchParams.get('partNumber')).toBe(
          String(part.partNumber),
        );
        expect(url.searchParams.get('uploadId')).toBe(result.upload.uploadId);
      }
    });
  });

  describe('refreshUploadParts', () => {
    it('should hide a video from a user who does not own it', async () => {
      // Arrange
      const ownerId = await createUserWithChannel();
      const otherId = await createUserWithChannel();
      const { publicId } = await service.createDraftUpload(ownerId, dto);

      // Act
      const attempt = service.refreshUploadParts(otherId, publicId, {
        partNumbers: [1],
      });

      // Assert
      await expect(attempt).rejects.toThrow(VideoNotFoundException);
    });

    it('should re-sign parts for the owner', async () => {
      const ownerId = await createUserWithChannel();
      const { publicId } = await service.createDraftUpload(ownerId, dto);

      const result = await service.refreshUploadParts(ownerId, publicId, {
        partNumbers: [2],
      });

      expect(result.parts.map((p) => p.partNumber)).toEqual([2]);
    });
  });

  describe('completeUpload', () => {
    async function uploadDraft(declaredSize: number, actualSize: number) {
      const ownerId = await createUserWithChannel();
      const draft = await service.createDraftUpload(ownerId, {
        fileName: 'aula.mp4',
        sizeBytes: declaredSize,
        contentType: 'video/mp4',
      });
      const eTag = await putPresignedPart(
        draft.upload.parts[0].url,
        Buffer.alloc(actualSize, 1),
      );
      return { ownerId, draft, parts: [{ partNumber: 1, eTag }] };
    }

    it('should mark the video processing and enqueue its processing job', async () => {
      // Arrange
      const { ownerId, draft, parts } = await uploadDraft(1048576, 1048576);

      // Act
      const result = await service.completeUpload(ownerId, draft.publicId, {
        parts,
      });

      // Assert
      expect(result.processingStatus).toBe(VideoProcessingStatus.PROCESSING);
      const stored = await videoRepository.findOneByOrFail({ id: draft.id });
      expect(stored.processing_status).toBe(VideoProcessingStatus.PROCESSING);
      expect(stored.upload_id).toBeNull();
      const job = await queue.getJob(draft.id);
      expect(job?.name).toBe('process-video');
      expect(job?.data).toEqual({ videoId: draft.id });
    });

    it('should fail the video and remove the object when sizes differ', async () => {
      // Arrange
      const { ownerId, draft, parts } = await uploadDraft(2097152, 1048576);

      // Act
      const attempt = service.completeUpload(ownerId, draft.publicId, {
        parts,
      });

      // Assert
      await expect(attempt).rejects.toThrow(UploadSizeMismatchException);
      const stored = await videoRepository.findOneByOrFail({ id: draft.id });
      expect(stored.processing_status).toBe(VideoProcessingStatus.FAILED);
      expect(stored.failure_reason).not.toBeNull();
      await expect(
        storage.getObjectSize(`videos/${draft.id}/original`),
      ).rejects.toBeInstanceOf(StorageObjectNotFoundError);
      await expect(queue.getJob(draft.id)).resolves.toBeUndefined();
    });
  });

  describe('playback', () => {
    const CLIP_SIZE = 2048;

    /** A ready video whose original actually exists in storage. */
    async function seedReadyVideo(): Promise<{
      ownerId: string;
      publicId: string;
    }> {
      const video = await seedVideo(dataSource, {
        processing_status: VideoProcessingStatus.READY,
        original_file_name: 'aula.mp4',
        size_bytes: CLIP_SIZE,
      });
      await storage.putObject(
        video.storage_key,
        Buffer.alloc(CLIP_SIZE, 7),
        'video/mp4',
      );
      const channel = await dataSource
        .getRepository(Channel)
        .findOneByOrFail({ id: video.channel_id });
      return { ownerId: channel.user_id, publicId: video.public_id };
    }

    it('should issue a stream URL that storage serves with 206 for a Range request', async () => {
      // Arrange
      const { ownerId, publicId } = await seedReadyVideo();

      // Act
      const { url } = await service.getStreamUrl(ownerId, publicId);
      const response = await fetch(url, {
        headers: { Range: 'bytes=0-1023' },
      });

      // Assert
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe(
        `bytes 0-1023/${CLIP_SIZE}`,
      );
      expect(response.headers.get('content-type')).toBe('video/mp4');
      expect((await response.arrayBuffer()).byteLength).toBe(1024);
    });

    it('should issue a download URL whose response is an attachment', async () => {
      const { ownerId, publicId } = await seedReadyVideo();

      const { url } = await service.getDownloadUrl(ownerId, publicId);
      const response = await fetch(url);

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toContain(
        'attachment; filename="aula.mp4"',
      );
      await response.arrayBuffer();
    });

    it('should refuse playback of a video that is still processing', async () => {
      const video = await seedVideo(dataSource);
      const channel = await dataSource
        .getRepository(Channel)
        .findOneByOrFail({ id: video.channel_id });

      await expect(
        service.getStreamUrl(channel.user_id, video.public_id),
      ).rejects.toThrow(VideoNotReadyException);
    });

    it('should hide the video from another user', async () => {
      const { publicId } = await seedReadyVideo();
      const strangerId = await createUserWithChannel();

      await expect(service.getOwnedVideo(strangerId, publicId)).rejects.toThrow(
        VideoNotFoundException,
      );
    });
  });
});
