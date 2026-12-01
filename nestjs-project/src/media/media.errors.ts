/**
 * The input is not a usable video (ffprobe failed, unreadable output, no video
 * stream, or no positive duration). Permanent: retrying cannot fix the file.
 */
export class MediaProbeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaProbeError';
  }
}
