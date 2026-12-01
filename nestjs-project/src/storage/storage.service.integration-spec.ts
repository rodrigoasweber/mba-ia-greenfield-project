import { randomBytes, randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  MIB,
  putPresignedPart,
  useInternalStorageEndpointForClients,
} from '../test/storage';
import {
  StorageObjectNotFoundError,
  StorageUploadRejectedError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageService (integration)', () => {
  let module: TestingModule;
  let storage: StorageService;
  const endpoint = process.env.STORAGE_ENDPOINT ?? 'http://minio:9000';
  const bucket = process.env.STORAGE_BUCKET ?? '';
  const testKey = (name: string) => `test/${randomUUID()}/${name}`;

  beforeAll(async () => {
    useInternalStorageEndpointForClients();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    await module.init(); // runs onModuleInit → ensureBucket
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await module.close();
  });

  describe('bucket bootstrap', () => {
    it('should keep the bucket private to anonymous reads', async () => {
      // Arrange
      const key = testKey('private.bin');
      await storage.putObject(key, Buffer.from('secret'), 'text/plain');

      // Act
      const response = await fetch(`${endpoint}/${bucket}/${key}`);

      // Assert
      expect(response.status).toBe(403);
    });

    it('should be idempotent when the bucket already exists', async () => {
      await expect(storage.ensureBucket()).resolves.toBeUndefined();
    });

    it('should expose ETag to cross-origin clients', async () => {
      // Arrange
      const key = testKey('cors.bin');
      await storage.putObject(key, Buffer.from('cors'), 'text/plain');
      const url = await storage.presignGetObject(key, {
        audience: 'public',
        expiresIn: 60,
      });

      // Act
      const response = await fetch(url, {
        headers: { Origin: 'http://localhost:3001' },
      });

      // Assert
      expect(response.status).toBe(200);
      const exposed = (
        response.headers.get('access-control-expose-headers') ?? ''
      ).toLowerCase();
      expect(exposed).toContain('etag');
    });
  });

  describe('multipart upload through presigned URLs', () => {
    it('should assemble an object whose size equals the sum of the parts', async () => {
      // Arrange
      const key = testKey('original');
      const first = randomBytes(5 * MIB);
      const second = randomBytes(1234);
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const [part1, part2] = await storage.presignUploadParts(
        key,
        uploadId,
        [1, 2],
        3600,
      );

      // Act
      const eTag1 = await putPresignedPart(part1.url, first);
      const eTag2 = await putPresignedPart(part2.url, second);
      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 2, eTag: eTag2 },
        { partNumber: 1, eTag: eTag1 },
      ]);

      // Assert
      await expect(storage.getObjectSize(key)).resolves.toBe(
        first.length + second.length,
      );
    });

    it('should sign part URLs with the requested expiry', async () => {
      const key = testKey('original');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      const [part] = await storage.presignUploadParts(key, uploadId, [1], 3600);

      expect(new URL(part.url).searchParams.get('X-Amz-Expires')).toBe('3600');
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should reject completion with an invalid ETag', async () => {
      // Arrange
      const key = testKey('original');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const [part] = await storage.presignUploadParts(key, uploadId, [1], 60);
      await putPresignedPart(part.url, randomBytes(1024));

      // Act
      const completion = storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, eTag: '"00000000000000000000000000000000"' },
      ]);

      // Assert
      await expect(completion).rejects.toBeInstanceOf(
        StorageUploadRejectedError,
      );
      await storage.abortMultipartUpload(key, uploadId);
    });

    it('should treat aborting the same upload twice as a no-op', async () => {
      const key = testKey('original');
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      await storage.abortMultipartUpload(key, uploadId);

      await expect(
        storage.abortMultipartUpload(key, uploadId),
      ).resolves.toBeUndefined();
    });
  });

  describe('object access', () => {
    it('should serve byte ranges with 206 through a presigned GET', async () => {
      // Arrange
      const key = testKey('original');
      const content = randomBytes(4096);
      await storage.putObject(key, content, 'video/mp4');
      const url = await storage.presignGetObject(key, {
        audience: 'public',
        expiresIn: 60,
      });

      // Act
      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });

      // Assert
      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe(
        `bytes 0-99/${content.length}`,
      );
      expect(Buffer.from(await response.arrayBuffer())).toEqual(
        content.subarray(0, 100),
      );
    });

    it('should apply the response content disposition override', async () => {
      const key = testKey('original');
      await storage.putObject(key, Buffer.from('x'), 'video/mp4');
      const url = await storage.presignGetObject(key, {
        audience: 'public',
        expiresIn: 60,
        responseContentDisposition: 'attachment; filename="aula.mp4"',
      });

      const response = await fetch(url);

      expect(response.headers.get('content-disposition')).toBe(
        'attachment; filename="aula.mp4"',
      );
    });

    it('should raise StorageObjectNotFoundError for a missing object', async () => {
      await expect(
        storage.getObjectSize(testKey('missing')),
      ).rejects.toBeInstanceOf(StorageObjectNotFoundError);
    });

    it('should delete an object', async () => {
      const key = testKey('original');
      await storage.putObject(key, Buffer.from('x'), 'video/mp4');

      await storage.deleteObject(key);

      await expect(storage.getObjectSize(key)).rejects.toBeInstanceOf(
        StorageObjectNotFoundError,
      );
    });
  });
});
