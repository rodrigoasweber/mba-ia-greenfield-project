import { randomBytes } from 'node:crypto';

export const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

/**
 * Short, unguessable public identifier for a video URL.
 * 8 random bytes → exactly 11 base64url characters (64 bits of entropy);
 * uniqueness is enforced by the `UQ_videos_public_id` index, callers regenerate on collision.
 */
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
