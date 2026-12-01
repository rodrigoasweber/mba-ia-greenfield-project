const MIB = 1024 * 1024;

export const VIDEO_UPLOAD = {
  /** 10 GiB (decided in phase-03-videos/TD-05 revision). */
  MAX_SIZE_BYTES: 10 * 1024 * MIB,
  /** 64 MiB → 160 parts for 10 GiB, far below S3's 10,000-part limit. */
  PART_SIZE_BYTES: 64 * MIB,
  PRESIGNED_URL_TTL_SECONDS: 3600,
  /** Attempts to insert a draft before giving up on public_id collisions. */
  PUBLIC_ID_MAX_ATTEMPTS: 3,
  /** S3 hard limit on the number of parts of a multipart upload. */
  MAX_PARTS: 10_000,
} as const;

export const VIDEO_CONTENT_TYPE_PATTERN = /^video\/[\w.+-]+$/;

export const PUBLIC_ID_UNIQUE_CONSTRAINT = 'UQ_videos_public_id';

export const VIDEO_FAILURE_REASONS = {
  SIZE_MISMATCH: 'uploaded size does not match declared size',
  UPLOAD_ABANDONED: 'upload abandoned',
} as const;

export const videoOriginalKey = (videoId: string): string =>
  `videos/${videoId}/original`;

export const videoThumbnailKey = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;

export const VIDEO_PLAYBACK = {
  /** Presigned GET TTL for stream, download and thumbnail URLs (phase-03-videos/TD-14). */
  URL_TTL_SECONDS: 3600,
} as const;
