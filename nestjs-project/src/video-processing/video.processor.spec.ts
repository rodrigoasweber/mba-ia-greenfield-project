import { Test } from '@nestjs/testing';
import { UnrecoverableError, type Job } from 'bullmq';
import { MediaProbeError } from '../media/media.errors';
import { StorageObjectNotFoundError } from '../storage/storage.errors';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';
import { ReconciliationService } from './reconciliation.service';
import { VideoMissingError } from './video-processing.errors';
import { VideoProcessingService } from './video-processing.service';
import { VideoProcessor } from './video.processor';

const processJob = (overrides: Partial<Job> = {}): Job =>
  ({
    name: 'process-video',
    data: { videoId: 'video-1' },
    opts: { attempts: 3 },
    attemptsMade: 1,
    ...overrides,
  }) as Job;

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  let processing: { processVideo: jest.Mock; markFailed: jest.Mock };
  let reconciliation: { reconcile: jest.Mock };
  let sweeper: { sweep: jest.Mock };

  beforeEach(async () => {
    processing = {
      processVideo: jest.fn().mockResolvedValue('ready'),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    reconciliation = { reconcile: jest.fn().mockResolvedValue({}) };
    sweeper = { sweep: jest.fn().mockResolvedValue(0) };
    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideoProcessingService, useValue: processing },
        { provide: ReconciliationService, useValue: reconciliation },
        { provide: AbandonedUploadSweeper, useValue: sweeper },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  describe('process', () => {
    it('should process the video referenced by a process-video job', async () => {
      await expect(processor.process(processJob())).resolves.toBe('ready');
      expect(processing.processVideo).toHaveBeenCalledWith('video-1');
    });

    it.each([
      ['missing video', new VideoMissingError('video-1')],
      ['invalid media', new MediaProbeError('input has no video stream')],
      ['missing original', new StorageObjectNotFoundError('videos/x/original')],
    ])('should fail fast without retries on %s', async (_case, error) => {
      processing.processVideo.mockRejectedValue(error);

      await expect(processor.process(processJob())).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
    });

    it('should let transient errors propagate so BullMQ retries them', async () => {
      const transient = new Error('connect ECONNREFUSED minio:9000');
      processing.processVideo.mockRejectedValue(transient);

      await expect(processor.process(processJob())).rejects.toBe(transient);
    });

    it('should dispatch maintenance jobs to their services', async () => {
      await processor.process(processJob({ name: 'reconcile-processing' }));
      await processor.process(processJob({ name: 'sweep-abandoned-uploads' }));

      expect(reconciliation.reconcile).toHaveBeenCalledTimes(1);
      expect(sweeper.sweep).toHaveBeenCalledTimes(1);
      expect(processing.processVideo).not.toHaveBeenCalled();
    });

    it('should reject unknown job names as unrecoverable', async () => {
      await expect(
        processor.process(processJob({ name: 'something-else' })),
      ).rejects.toBeInstanceOf(UnrecoverableError);
    });
  });

  describe('onFailed', () => {
    it('should mark the video failed when the error is permanent', async () => {
      await processor.onFailed(
        processJob({ attemptsMade: 1 }),
        new UnrecoverableError('input has no video stream'),
      );

      expect(processing.markFailed).toHaveBeenCalledWith(
        'video-1',
        'input has no video stream',
      );
    });

    it('should mark the video failed after the last attempt', async () => {
      await processor.onFailed(
        processJob({ attemptsMade: 3 }),
        new Error('storage unavailable'),
      );

      expect(processing.markFailed).toHaveBeenCalledWith(
        'video-1',
        'storage unavailable',
      );
    });

    it('should not mark the video failed while retries remain', async () => {
      await processor.onFailed(
        processJob({ attemptsMade: 1 }),
        new Error('storage unavailable'),
      );

      expect(processing.markFailed).not.toHaveBeenCalled();
    });

    it('should swallow and log errors while recording the failure', async () => {
      processing.markFailed.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(processJob(), new UnrecoverableError('bad')),
      ).resolves.toBeUndefined();
    });
  });

  describe('onError', () => {
    it('should log worker errors instead of rethrowing', () => {
      expect(() =>
        processor.onError(new Error('connection lost')),
      ).not.toThrow();
    });
  });
});
