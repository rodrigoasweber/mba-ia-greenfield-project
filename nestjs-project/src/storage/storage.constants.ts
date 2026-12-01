export const STORAGE_REJECTED_UPLOAD_ERRORS = [
  'InvalidPart',
  'InvalidPartOrder',
  'NoSuchUpload',
  'EntityTooSmall',
] as const;

export const STORAGE_NOT_FOUND_ERRORS = ['NotFound', 'NoSuchKey'] as const;

export const STORAGE_BUCKET_CORS = {
  AllowedOrigins: ['*'],
  AllowedMethods: ['GET', 'PUT', 'HEAD'],
  AllowedHeaders: ['*'],
  // Clients must read each part's ETag to complete a multipart upload.
  ExposeHeaders: ['ETag', 'Content-Range', 'Accept-Ranges'],
} as const;
