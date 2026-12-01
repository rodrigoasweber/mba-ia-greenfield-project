import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { useInternalStorageEndpointForClients } from '../test/storage';
import { User } from '../users/entities/user.entity';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './entities/video.entity';
import { VideoNotFoundException } from './videos.exceptions';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration)', () => {
  let module: TestingModule;
  let service: VideosService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    useInternalStorageEndpointForClients();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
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
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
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
});
