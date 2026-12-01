import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { useInternalStorageEndpointForClients } from '../test/storage';
import { backdateVideo, seedVideo } from '../test/videos';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('AbandonedUploadSweeper (integration — DB + MinIO)', () => {
  let module: TestingModule;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let storage: StorageService;
  let sweeper: AbandonedUploadSweeper;

  beforeAll(async () => {
    useInternalStorageEndpointForClients();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        TypeOrmModule.forRoot(
          createTestDataSource(ALL_ENTITIES, { synchronize: false }).options,
        ),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [AbandonedUploadSweeper],
    }).compile();
    await module.init();
    dataSource = module.get(DataSource);
    videos = dataSource.getRepository(Video);
    storage = module.get(StorageService);
    sweeper = module.get(AbandonedUploadSweeper);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  async function seedUploading(hoursAgo: number): Promise<Video> {
    const video = await seedVideo(dataSource, {
      processing_status: VideoProcessingStatus.UPLOADING,
    });
    video.upload_id = await storage.createMultipartUpload(
      video.storage_key,
      'video/mp4',
    );
    await videos.save(video);
    await backdateVideo(dataSource, video.id, hoursAgo);
    return video;
  }

  it('should fail an upload idle for more than 24h and abort its multipart upload', async () => {
    // Arrange
    const video = await seedUploading(25);
    const uploadId = video.upload_id as string;

    // Act
    const swept = await sweeper.sweep();

    // Assert
    expect(swept).toBe(1);
    const stored = await videos.findOneByOrFail({ id: video.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.FAILED);
    expect(stored.failure_reason).toBe('upload abandoned');
    expect(stored.upload_id).toBeNull();
    expect(stored.processed_at).toBeInstanceOf(Date);
    const [part] = await storage.presignUploadParts(
      video.storage_key,
      uploadId,
      [1],
      60,
    );
    const response = await fetch(part.url, {
      method: 'PUT',
      body: new Uint8Array(16),
    });
    expect(response.status).toBe(404); // NoSuchUpload
  });

  it('should leave a recent upload untouched', async () => {
    const video = await seedUploading(1);

    const swept = await sweeper.sweep();

    expect(swept).toBe(0);
    const stored = await videos.findOneByOrFail({ id: video.id });
    expect(stored.processing_status).toBe(VideoProcessingStatus.UPLOADING);
    expect(stored.upload_id).toBe(video.upload_id);
  });

  it('should not touch videos in other states', async () => {
    const video = await seedVideo(dataSource, {
      processing_status: VideoProcessingStatus.PROCESSING,
    });
    await backdateVideo(dataSource, video.id, 48);

    await expect(sweeper.sweep()).resolves.toBe(0);
  });
});
