import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video, VideoProcessingStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';

/** Persists a user + channel + video row directly (no API, no storage). */
export async function seedVideo(
  dataSource: DataSource,
  overrides: Partial<Video> = {},
): Promise<Video> {
  const user = await dataSource.getRepository(User).save({
    email: `seed_${randomUUID()}@example.com`,
    password: 'hashed',
    is_confirmed: true,
  });
  const channel = await dataSource.getRepository(Channel).save({
    name: 'Seed channel',
    nickname: `seed_${randomUUID().slice(0, 8)}`,
    user_id: user.id,
  });
  const id = overrides.id ?? randomUUID();
  const videos = dataSource.getRepository(Video);
  return videos.save(
    videos.create({
      id,
      public_id: generatePublicId(),
      channel_id: channel.id,
      title: 'seed',
      original_file_name: 'seed.mp4',
      content_type: 'video/mp4',
      size_bytes: 1024,
      storage_key: `videos/${id}/original`,
      processing_status: VideoProcessingStatus.PROCESSING,
      ...overrides,
    }),
  );
}

/** `updated_at` is managed by TypeORM on save; backdate it with raw SQL. */
export async function backdateVideo(
  dataSource: DataSource,
  videoId: string,
  hoursAgo: number,
): Promise<void> {
  await dataSource.query(
    'UPDATE "videos" SET "updated_at" = $1 WHERE "id" = $2',
    [new Date(Date.now() - hoursAgo * 3600 * 1000), videoId],
  );
}
