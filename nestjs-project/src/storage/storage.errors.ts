/**
 * The storage refused to assemble a multipart upload (bad/missing ETag,
 * wrong part order, or unknown upload). The videos domain maps it to
 * INVALID_UPLOAD_PARTS.
 */
export class StorageUploadRejectedError extends Error {
  constructor(
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'StorageUploadRejectedError';
  }
}

/** The requested object does not exist in the bucket. */
export class StorageObjectNotFoundError extends Error {
  constructor(public readonly key: string) {
    super(`Object not found: ${key}`);
    this.name = 'StorageObjectNotFoundError';
  }
}
