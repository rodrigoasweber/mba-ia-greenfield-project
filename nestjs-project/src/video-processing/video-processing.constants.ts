import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing';

export const VIDEO_JOBS = {
  PROCESS: 'process-video',
  RECONCILE: 'reconcile-processing',
  SWEEP_ABANDONED_UPLOADS: 'sweep-abandoned-uploads',
} as const;

export interface ProcessVideoJobData {
  videoId: string;
}

/** Retry policy decided in phase-03-videos/TD-16 (revision 2026-11-30). */
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
} satisfies JobsOptions;

export const VIDEO_MAINTENANCE = {
  /** Cadence of both maintenance schedulers (TD-16 / TD-05 revisions). */
  INTERVAL_MS: 10 * 60 * 1000,
  /** Uploads still `uploading` after this window are abandoned (TD-05 revision). */
  ABANDONED_UPLOAD_AFTER_MS: 24 * 60 * 60 * 1000,
} as const;
