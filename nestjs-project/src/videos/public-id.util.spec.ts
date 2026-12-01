import { generatePublicId, PUBLIC_ID_PATTERN } from './public-id.util';

describe('generatePublicId', () => {
  it('should return 11 base64url characters', () => {
    const publicId = generatePublicId();

    expect(publicId).toHaveLength(11);
    expect(publicId).toMatch(PUBLIC_ID_PATTERN);
  });

  it('should return a different id on each call', () => {
    const ids = new Set(Array.from({ length: 1000 }, () => generatePublicId()));

    expect(ids.size).toBe(1000);
  });
});
