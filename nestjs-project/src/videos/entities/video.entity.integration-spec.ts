import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { generatePublicId } from '../public-id.util';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let channelRepository: Repository<Channel>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    channelRepository = dataSource.getRepository(Channel);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
  });

  let counter = 0;
  async function createChannel(): Promise<Channel> {
    const n = ++counter;
    const user = await userRepository.save(
      userRepository.create({
        email: `video_user_${n}@example.com`,
        password: 'hashed',
      }),
    );
    return channelRepository.save(
      channelRepository.create({
        name: `Channel ${n}`,
        nickname: `video_channel_${n}`,
        user_id: user.id,
      }),
    );
  }

  function buildVideo(
    channelId: string,
    overrides: Partial<Video> = {},
  ): Partial<Video> {
    const id = randomUUID();
    return {
      id,
      public_id: generatePublicId(),
      channel_id: channelId,
      title: 'aula',
      original_file_name: 'aula.mp4',
      content_type: 'video/mp4',
      size_bytes: 10737418240,
      storage_key: `videos/${id}/original`,
      ...overrides,
    };
  }

  it('should default to uploading/draft and round-trip numeric columns', async () => {
    // Arrange
    const channel = await createChannel();

    // Act
    const saved = await videoRepository.save(
      videoRepository.create(buildVideo(channel.id)),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    // Assert
    expect(found.processing_status).toBe(VideoProcessingStatus.UPLOADING);
    expect(found.publication_status).toBe(VideoPublicationStatus.DRAFT);
    expect(found.size_bytes).toBe(10737418240);
    expect(found.duration_seconds).toBeNull();
    expect(found.upload_id).toBeNull();
    expect(found.created_at).toBeInstanceOf(Date);
  });

  it('should persist metadata as jsonb and duration as a number', async () => {
    const channel = await createChannel();
    const metadata = { format: { duration: '5.000' }, streams: [] };

    const saved = await videoRepository.save(
      videoRepository.create(
        buildVideo(channel.id, { duration_seconds: 5.042, metadata }),
      ),
    );
    const found = await videoRepository.findOneByOrFail({ id: saved.id });

    expect(found.duration_seconds).toBe(5.042);
    expect(found.metadata).toEqual(metadata);
  });

  it('should reject a duplicated public_id', async () => {
    // Arrange
    const channel = await createChannel();
    const publicId = generatePublicId();
    await videoRepository.save(
      videoRepository.create(buildVideo(channel.id, { public_id: publicId })),
    );

    // Act
    const duplicate = videoRepository.save(
      videoRepository.create(buildVideo(channel.id, { public_id: publicId })),
    );

    // Assert
    await expect(duplicate).rejects.toThrow(/UQ_videos_public_id/);
  });

  it('should reject a video whose channel does not exist', async () => {
    const insert = videoRepository.save(
      videoRepository.create(buildVideo(randomUUID())),
    );

    await expect(insert).rejects.toThrow(/foreign key/i);
  });

  it('should delete the videos of a deleted channel', async () => {
    // Arrange
    const channel = await createChannel();
    const video = await videoRepository.save(
      videoRepository.create(buildVideo(channel.id)),
    );

    // Act
    await channelRepository.delete({ id: channel.id });

    // Assert
    await expect(
      videoRepository.findOneBy({ id: video.id }),
    ).resolves.toBeNull();
  });
});
