import { computeThumbnailOffset } from './thumbnail-offset';

describe('computeThumbnailOffset', () => {
  it('should take the frame at 10% of a long video', () => {
    expect(computeThumbnailOffset(100)).toBe(10);
  });

  it('should keep the offset at least 0.1s before the end of a short video', () => {
    const offset = computeThumbnailOffset(0.5);

    expect(offset).toBeCloseTo(0.05);
    expect(offset).toBeLessThanOrEqual(0.5 - 0.1);
  });

  it('should clamp to 0 for videos shorter than the end margin', () => {
    expect(computeThumbnailOffset(0.05)).toBe(0);
  });

  it('should return 0 for a zero duration', () => {
    expect(computeThumbnailOffset(0)).toBe(0);
  });
});
