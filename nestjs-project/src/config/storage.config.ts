import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  // Internal endpoint (Compose service name): API operations + worker FFmpeg input.
  endpoint: process.env.STORAGE_ENDPOINT || 'http://minio:9000',
  // Public endpoint: signs presigned URLs handed to clients (signature is host-bound).
  publicEndpoint:
    process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKeyId: process.env.STORAGE_ACCESS_KEY ?? '',
  secretAccessKey: process.env.STORAGE_SECRET_KEY ?? '',
  bucket: process.env.STORAGE_BUCKET ?? '',
}));
