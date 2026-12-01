/** Fraction of the duration where the thumbnail frame is taken (TD-10 revision). */
export const THUMBNAIL_POSITION = 0.1;
/** Keep the seek strictly before the end so very short videos still yield a frame. */
export const THUMBNAIL_END_MARGIN_SECONDS = 0.1;

/** clamp(10% × duration, 0, duration − 0.1s) — never negative. */
export function computeThumbnailOffset(durationSeconds: number): number {
  const upperBound = Math.max(
    0,
    durationSeconds - THUMBNAIL_END_MARGIN_SECONDS,
  );
  const offset = durationSeconds * THUMBNAIL_POSITION;
  return Math.min(Math.max(offset, 0), upperBound);
}
