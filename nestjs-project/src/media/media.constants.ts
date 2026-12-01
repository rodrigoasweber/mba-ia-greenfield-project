export const MEDIA_LIMITS = {
  /** ffprobe/ffmpeg read the source over HTTP Range; keep a hard ceiling per call. */
  PROBE_TIMEOUT_MS: 120_000,
  THUMBNAIL_TIMEOUT_MS: 120_000,
  PROBE_MAX_BUFFER_BYTES: 16 * 1024 * 1024,
  THUMBNAIL_MAX_BUFFER_BYTES: 32 * 1024 * 1024,
} as const;

export const THUMBNAIL = {
  MAX_WIDTH: 1280,
  JPEG_QSCALE: '2',
  CONTENT_TYPE: 'image/jpeg',
} as const;
