/** The job references a video that no longer exists. Permanent. */
export class VideoMissingError extends Error {
  constructor(videoId: string) {
    super(`Video ${videoId} does not exist`);
    this.name = 'VideoMissingError';
  }
}
