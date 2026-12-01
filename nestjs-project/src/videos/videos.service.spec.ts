import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageUploadRejectedError } from '../storage/storage.errors';
import {
  StorageService,
  type PresignGetOptions,
} from '../storage/storage.service';
import { VideoProcessingQueue } from '../video-processing/video-processing.queue';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './entities/video.entity';
import {
  PUBLIC_ID_UNIQUE_CONSTRAINT,
  VIDEO_PLAYBACK,
  VIDEO_UPLOAD,
} from './videos.constants';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  InvalidUploadPartsException,
  InvalidUploadStateException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
} from './videos.exceptions';
import { partCountFor, VideosService } from './videos.service';

const USER_ID = 'user-1';
const CHANNEL = { id: 'channel-1', user_id: USER_ID } as Channel;

const publicIdCollision = () =>
  new QueryFailedError('INSERT', [], {
    code: '23505',
    constraint: PUBLIC_ID_UNIQUE_CONSTRAINT,
  } as unknown as Error);

describe('VideosService', () => {
  let service: VideosService;
  let videoRepository: {
    create: jest.Mock;
    save: jest.Mock;
    delete: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let channelRepository: { findOne: jest.Mock };
  let storage: {
    createMultipartUpload: jest.Mock;
    presignUploadParts: jest.Mock;
    completeMultipartUpload: jest.Mock;
    getObjectSize: jest.Mock;
    deleteObject: jest.Mock;
    presignGetObject: jest.Mock;
  };
  let processingQueue: { enqueueProcessing: jest.Mock };
  let queryBuilderResult: Video | null;

  beforeEach(async () => {
    queryBuilderResult = null;
    const queryBuilder = {
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getOne: jest.fn(() => Promise.resolve(queryBuilderResult)),
    };
    videoRepository = {
      create: jest.fn((data: Partial<Video>) => ({
        processing_status: VideoProcessingStatus.UPLOADING,
        publication_status: VideoPublicationStatus.DRAFT,
        upload_id: null,
        ...data,
      })),
      save: jest.fn((video: Video) => Promise.resolve(video)),
      delete: jest.fn(),
      createQueryBuilder: jest.fn(() => queryBuilder),
    };
    channelRepository = { findOne: jest.fn().mockResolvedValue(CHANNEL) };
    processingQueue = {
      enqueueProcessing: jest.fn().mockResolvedValue(undefined),
    };
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
      completeMultipartUpload: jest.fn().mockResolvedValue(undefined),
      getObjectSize: jest.fn(),
      deleteObject: jest.fn().mockResolvedValue(undefined),
      presignGetObject: jest.fn((key: string) =>
        Promise.resolve(`http://storage/${key}?signed`),
      ),
      presignUploadParts: jest.fn(
        (_key: string, _uploadId: string, partNumbers: number[]) =>
          Promise.resolve(
            partNumbers.map((partNumber) => ({
              partNumber,
              url: `http://storage/part-${partNumber}`,
            })),
          ),
      ),
    };

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: videoRepository },
        { provide: getRepositoryToken(Channel), useValue: channelRepository },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingQueue, useValue: processingQueue },
      ],
    }).compile();

    service = module.get(VideosService);
  });

  describe('partCountFor', () => {
    it('should split 10 GiB into 160 parts of 64 MiB', () => {
      expect(partCountFor(VIDEO_UPLOAD.MAX_SIZE_BYTES)).toBe(160);
    });

    it('should round a partial last part up', () => {
      expect(partCountFor(VIDEO_UPLOAD.PART_SIZE_BYTES + 1)).toBe(2);
      expect(partCountFor(1)).toBe(1);
    });
  });

  const createdVideos = (): Partial<Video>[] =>
    (videoRepository.create.mock.calls as [Partial<Video>][]).map(
      ([video]) => video,
    );

  describe('createDraftUpload', () => {
    const dto = {
      fileName: 'aula.final.mp4',
      sizeBytes: 3 * VIDEO_UPLOAD.PART_SIZE_BYTES,
      contentType: 'video/mp4',
    };

    it('should default the title to the file name without its extension', async () => {
      const result = await service.createDraftUpload(USER_ID, dto);

      expect(result.title).toBe('aula.final');
    });

    it('should keep an explicit title', async () => {
      const result = await service.createDraftUpload(USER_ID, {
        ...dto,
        title: 'Minha aula',
      });

      expect(result.title).toBe('Minha aula');
    });

    it('should open the multipart upload and sign one URL per part', async () => {
      const result = await service.createDraftUpload(USER_ID, dto);

      expect(storage.createMultipartUpload).toHaveBeenCalledWith(
        `videos/${result.id}/original`,
        'video/mp4',
      );
      expect(result.upload).toMatchObject({
        uploadId: 'upload-1',
        partSize: VIDEO_UPLOAD.PART_SIZE_BYTES,
        partCount: 3,
      });
      expect(result.upload.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
      expect(storage.presignUploadParts).toHaveBeenCalledWith(
        `videos/${result.id}/original`,
        'upload-1',
        [1, 2, 3],
        VIDEO_UPLOAD.PRESIGNED_URL_TTL_SECONDS,
      );
    });

    it('should throw ChannelNotFoundException when the user has no channel', async () => {
      channelRepository.findOne.mockResolvedValue(null);

      await expect(service.createDraftUpload(USER_ID, dto)).rejects.toThrow(
        ChannelNotFoundException,
      );
    });

    it('should regenerate the public id after a collision', async () => {
      videoRepository.save
        .mockRejectedValueOnce(publicIdCollision())
        .mockImplementation((video: Video) => Promise.resolve(video));

      await service.createDraftUpload(USER_ID, dto);

      const firstId = createdVideos()[0].public_id;
      const secondId = createdVideos()[1].public_id;
      expect(firstId).not.toBe(secondId);
    });

    it('should give up after the maximum number of collisions', async () => {
      videoRepository.save.mockRejectedValue(publicIdCollision());

      await expect(service.createDraftUpload(USER_ID, dto)).rejects.toThrow(
        QueryFailedError,
      );
      expect(videoRepository.save).toHaveBeenCalledTimes(
        VIDEO_UPLOAD.PUBLIC_ID_MAX_ATTEMPTS,
      );
    });

    it('should delete the draft when the multipart upload cannot be opened', async () => {
      storage.createMultipartUpload.mockRejectedValue(
        new Error('storage down'),
      );

      await expect(service.createDraftUpload(USER_ID, dto)).rejects.toThrow(
        'storage down',
      );
      expect(videoRepository.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('refreshUploadParts', () => {
    const uploading = (overrides: Partial<Video> = {}) =>
      ({
        id: 'video-1',
        public_id: 'AAAAAAAAAAA',
        storage_key: 'videos/video-1/original',
        upload_id: 'upload-1',
        size_bytes: 2 * VIDEO_UPLOAD.PART_SIZE_BYTES,
        processing_status: VideoProcessingStatus.UPLOADING,
        ...overrides,
      }) as Video;

    it('should re-sign the requested parts', async () => {
      queryBuilderResult = uploading();

      const result = await service.refreshUploadParts(USER_ID, 'AAAAAAAAAAA', {
        partNumbers: [2],
      });

      expect(result.parts).toEqual([
        { partNumber: 2, url: 'http://storage/part-2' },
      ]);
    });

    it('should reject a part number above the part count', async () => {
      queryBuilderResult = uploading();

      await expect(
        service.refreshUploadParts(USER_ID, 'AAAAAAAAAAA', {
          partNumbers: [3],
        }),
      ).rejects.toThrow(InvalidPartNumberException);
    });

    it('should reject videos that are no longer uploading', async () => {
      queryBuilderResult = uploading({
        processing_status: VideoProcessingStatus.PROCESSING,
      });

      await expect(
        service.refreshUploadParts(USER_ID, 'AAAAAAAAAAA', {
          partNumbers: [1],
        }),
      ).rejects.toThrow(InvalidUploadStateException);
    });

    it('should treat a video not owned by the caller as not found', async () => {
      queryBuilderResult = null;

      await expect(
        service.refreshUploadParts(USER_ID, 'AAAAAAAAAAA', {
          partNumbers: [1],
        }),
      ).rejects.toThrow(VideoNotFoundException);
    });

    it('should reject a malformed public id without querying', async () => {
      await expect(
        service.refreshUploadParts(USER_ID, 'not-valid', { partNumbers: [1] }),
      ).rejects.toThrow(VideoNotFoundException);
      expect(videoRepository.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('completeUpload', () => {
    const parts = [{ partNumber: 1, eTag: '"etag-1"' }];
    const uploading = (overrides: Partial<Video> = {}) =>
      ({
        id: 'video-1',
        public_id: 'AAAAAAAAAAA',
        storage_key: 'videos/video-1/original',
        upload_id: 'upload-1',
        size_bytes: 1048576,
        processing_status: VideoProcessingStatus.UPLOADING,
        failure_reason: null,
        processed_at: null,
        ...overrides,
      }) as Video;

    it('should persist processing before enqueueing the job', async () => {
      // Arrange
      queryBuilderResult = uploading();
      storage.getObjectSize.mockResolvedValue(1048576);

      // Act
      const result = await service.completeUpload(USER_ID, 'AAAAAAAAAAA', {
        parts,
      });

      // Assert
      expect(result).toEqual({
        id: 'video-1',
        publicId: 'AAAAAAAAAAA',
        processingStatus: VideoProcessingStatus.PROCESSING,
      });
      const [[saved]] = videoRepository.save.mock.calls as [Video][];
      expect(saved.processing_status).toBe(VideoProcessingStatus.PROCESSING);
      expect(saved.upload_id).toBeNull();
      expect(processingQueue.enqueueProcessing).toHaveBeenCalledWith('video-1');
      expect(videoRepository.save.mock.invocationCallOrder[0]).toBeLessThan(
        processingQueue.enqueueProcessing.mock.invocationCallOrder[0],
      );
    });

    it('should reject videos that are no longer uploading', async () => {
      queryBuilderResult = uploading({
        processing_status: VideoProcessingStatus.PROCESSING,
      });

      await expect(
        service.completeUpload(USER_ID, 'AAAAAAAAAAA', { parts }),
      ).rejects.toThrow(InvalidUploadStateException);
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it('should map rejected parts to InvalidUploadPartsException', async () => {
      queryBuilderResult = uploading();
      storage.completeMultipartUpload.mockRejectedValue(
        new StorageUploadRejectedError('InvalidPart', 'bad etag'),
      );

      await expect(
        service.completeUpload(USER_ID, 'AAAAAAAAAAA', { parts }),
      ).rejects.toThrow(InvalidUploadPartsException);
      expect(videoRepository.save).not.toHaveBeenCalled();
      expect(processingQueue.enqueueProcessing).not.toHaveBeenCalled();
    });

    it('should fail the video and drop the object on size mismatch', async () => {
      // Arrange
      queryBuilderResult = uploading({ size_bytes: 2097152 });
      storage.getObjectSize.mockResolvedValue(1048576);

      // Act
      const attempt = service.completeUpload(USER_ID, 'AAAAAAAAAAA', {
        parts,
      });

      // Assert
      await expect(attempt).rejects.toThrow(UploadSizeMismatchException);
      expect(storage.deleteObject).toHaveBeenCalledWith(
        'videos/video-1/original',
      );
      const [[saved]] = videoRepository.save.mock.calls as [Video][];
      expect(saved.processing_status).toBe(VideoProcessingStatus.FAILED);
      expect(saved.failure_reason).not.toBeNull();
      expect(saved.processed_at).toBeInstanceOf(Date);
      expect(processingQueue.enqueueProcessing).not.toHaveBeenCalled();
    });
  });

  describe('playback', () => {
    const ready = (overrides: Partial<Video> = {}) =>
      ({
        id: 'video-1',
        public_id: 'AAAAAAAAAAA',
        title: 'aula',
        original_file_name: 'aula.mp4',
        content_type: 'video/mp4',
        size_bytes: 2048,
        storage_key: 'videos/video-1/original',
        thumbnail_key: 'videos/video-1/thumbnail.jpg',
        processing_status: VideoProcessingStatus.READY,
        publication_status: VideoPublicationStatus.DRAFT,
        failure_reason: null,
        duration_seconds: 5,
        width: 1280,
        height: 720,
        created_at: new Date('2026-12-01T10:00:00Z'),
        processed_at: new Date('2026-12-01T10:01:00Z'),
        ...overrides,
      }) as Video;

    describe('getOwnedVideo', () => {
      it('should map the video and sign a public thumbnail URL', async () => {
        // Arrange
        queryBuilderResult = ready();

        // Act
        const details = await service.getOwnedVideo(USER_ID, 'AAAAAAAAAAA');

        // Assert
        expect(details).toEqual({
          id: 'video-1',
          publicId: 'AAAAAAAAAAA',
          title: 'aula',
          processingStatus: VideoProcessingStatus.READY,
          publicationStatus: VideoPublicationStatus.DRAFT,
          failureReason: null,
          sizeBytes: 2048,
          contentType: 'video/mp4',
          durationSeconds: 5,
          width: 1280,
          height: 720,
          thumbnailUrl: 'http://storage/videos/video-1/thumbnail.jpg?signed',
          createdAt: '2026-12-01T10:00:00.000Z',
          processedAt: '2026-12-01T10:01:00.000Z',
        });
        expect(storage.presignGetObject).toHaveBeenCalledWith(
          'videos/video-1/thumbnail.jpg',
          { audience: 'public', expiresIn: VIDEO_PLAYBACK.URL_TTL_SECONDS },
        );
      });

      it('should return a null thumbnail before processing generates one', async () => {
        queryBuilderResult = ready({
          thumbnail_key: null,
          processing_status: VideoProcessingStatus.UPLOADING,
          duration_seconds: null,
          processed_at: null,
        });

        const details = await service.getOwnedVideo(USER_ID, 'AAAAAAAAAAA');

        expect(details.thumbnailUrl).toBeNull();
        expect(details.processedAt).toBeNull();
        expect(storage.presignGetObject).not.toHaveBeenCalled();
      });

      it('should treat a video not owned by the caller as not found', async () => {
        queryBuilderResult = null;

        await expect(
          service.getOwnedVideo(USER_ID, 'AAAAAAAAAAA'),
        ).rejects.toThrow(VideoNotFoundException);
      });
    });

    describe('getStreamUrl', () => {
      it('should sign a public GET of the original with its content type', async () => {
        // Arrange
        queryBuilderResult = ready();
        const before = Date.now();

        // Act
        const playback = await service.getStreamUrl(USER_ID, 'AAAAAAAAAAA');

        // Assert
        expect(playback.url).toBe(
          'http://storage/videos/video-1/original?signed',
        );
        expect(storage.presignGetObject).toHaveBeenCalledWith(
          'videos/video-1/original',
          {
            audience: 'public',
            expiresIn: VIDEO_PLAYBACK.URL_TTL_SECONDS,
            responseContentType: 'video/mp4',
          },
        );
        expect(Date.parse(playback.expiresAt)).toBeGreaterThanOrEqual(
          before + VIDEO_PLAYBACK.URL_TTL_SECONDS * 1000 - 1000,
        );
      });

      it.each([
        VideoProcessingStatus.UPLOADING,
        VideoProcessingStatus.PROCESSING,
        VideoProcessingStatus.FAILED,
      ])('should reject a %s video as not ready', async (status) => {
        queryBuilderResult = ready({ processing_status: status });

        await expect(
          service.getStreamUrl(USER_ID, 'AAAAAAAAAAA'),
        ).rejects.toThrow(VideoNotReadyException);
        expect(storage.presignGetObject).not.toHaveBeenCalled();
      });

      it('should treat a video not owned by the caller as not found', async () => {
        queryBuilderResult = null;

        await expect(
          service.getStreamUrl(USER_ID, 'AAAAAAAAAAA'),
        ).rejects.toThrow(VideoNotFoundException);
      });
    });

    describe('getDownloadUrl', () => {
      it('should sign a GET that forces an attachment with the original name', async () => {
        queryBuilderResult = ready();

        await service.getDownloadUrl(USER_ID, 'AAAAAAAAAAA');

        const [[, options]] = storage.presignGetObject.mock.calls as [
          string,
          PresignGetOptions,
        ][];
        expect(options.responseContentDisposition).toMatch(
          /^attachment; filename="aula\.mp4"/,
        );
      });

      it('should reject a video that is not ready', async () => {
        queryBuilderResult = ready({
          processing_status: VideoProcessingStatus.PROCESSING,
        });

        await expect(
          service.getDownloadUrl(USER_ID, 'AAAAAAAAAAA'),
        ).rejects.toThrow(VideoNotReadyException);
      });
    });
  });
});
