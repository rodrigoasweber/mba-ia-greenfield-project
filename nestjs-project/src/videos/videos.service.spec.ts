import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { StorageService } from '../storage/storage.service';
import {
  Video,
  VideoProcessingStatus,
  VideoPublicationStatus,
} from './entities/video.entity';
import { PUBLIC_ID_UNIQUE_CONSTRAINT, VIDEO_UPLOAD } from './videos.constants';
import {
  ChannelNotFoundException,
  InvalidPartNumberException,
  InvalidUploadStateException,
  VideoNotFoundException,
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
  };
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
    storage = {
      createMultipartUpload: jest.fn().mockResolvedValue('upload-1'),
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
});
