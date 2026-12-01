import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  createTempDir,
  generateTestClip,
  probeDimensions,
  removeTempDir,
} from '../test/media';
import { MediaProbeError } from './media.errors';
import { MediaService } from './media.service';
import { computeThumbnailOffset } from './thumbnail-offset';

describe('MediaService (integration, system FFmpeg)', () => {
  const media = new MediaService();
  let dir: string;
  let fullHdClip: string;
  let smallClip: string;

  beforeAll(async () => {
    dir = await createTempDir();
    fullHdClip = await generateTestClip(dir, {
      width: 1920,
      height: 1080,
      seconds: 5,
    });
    smallClip = await generateTestClip(dir, {
      width: 640,
      height: 360,
      seconds: 2,
    });
  }, 60_000);

  afterAll(async () => {
    await removeTempDir(dir);
  });

  describe('probe', () => {
    it('should extract duration, dimensions and the raw document', async () => {
      const result = await media.probe(fullHdClip);

      expect(result.durationSeconds).toBeCloseTo(5, 0);
      expect(result.width).toBe(1920);
      expect(result.height).toBe(1080);
      expect(result.raw).toHaveProperty('format');
      expect(result.raw).toHaveProperty('streams');
    });

    it('should raise MediaProbeError for a file that is not a video', async () => {
      const notVideo = join(dir, 'notes.mp4');
      await writeFile(notVideo, 'this is not a video');

      await expect(media.probe(notVideo)).rejects.toBeInstanceOf(
        MediaProbeError,
      );
    });

    it('should raise MediaProbeError for a missing input', async () => {
      await expect(
        media.probe(join(dir, 'missing.mp4')),
      ).rejects.toBeInstanceOf(MediaProbeError);
    });
  });

  describe('extractThumbnail', () => {
    it('should scale a 1920px video down to a 1280px JPEG keeping the aspect ratio', async () => {
      // Arrange
      const offset = computeThumbnailOffset(5);

      // Act
      const jpeg = await media.extractThumbnail(fullHdClip, offset);

      // Assert
      const file = join(dir, 'thumb-full.jpg');
      await writeFile(file, jpeg);
      await expect(probeDimensions(file)).resolves.toEqual({
        width: 1280,
        height: 720,
        codec: 'mjpeg',
      });
    });

    it('should not upscale a video narrower than 1280px', async () => {
      const jpeg = await media.extractThumbnail(
        smallClip,
        computeThumbnailOffset(2),
      );

      const file = join(dir, 'thumb-small.jpg');
      await writeFile(file, jpeg);
      await expect(probeDimensions(file)).resolves.toMatchObject({
        width: 640,
        height: 360,
      });
    });
  });
});
