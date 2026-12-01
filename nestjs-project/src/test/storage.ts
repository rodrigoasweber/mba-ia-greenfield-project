/**
 * Tests run inside the `nestjs-api` container, where `localhost:9000` (the
 * client-facing STORAGE_PUBLIC_ENDPOINT) is not MinIO. Point client-facing
 * presigned URLs at the Compose-internal endpoint so tests can follow them.
 * Must run before the storage config factory is evaluated (module compile).
 */
export function useInternalStorageEndpointForClients(): void {
  process.env.STORAGE_PUBLIC_ENDPOINT =
    process.env.STORAGE_ENDPOINT ?? 'http://minio:9000';
}

export const MIB = 1024 * 1024;

/** Uploads one part to a presigned UploadPart URL and returns its ETag. */
export async function putPresignedPart(
  url: string,
  body: Buffer,
): Promise<string> {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  if (!response.ok) {
    throw new Error(
      `Part upload failed: ${response.status} ${await response.text()}`,
    );
  }
  const eTag = response.headers.get('etag');
  if (!eTag) throw new Error('Part upload returned no ETag header');
  return eTag;
}
