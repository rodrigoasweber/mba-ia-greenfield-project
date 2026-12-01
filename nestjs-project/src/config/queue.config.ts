import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  host: process.env.QUEUE_HOST || 'valkey',
  port: parseInt(process.env.QUEUE_PORT ?? '6379', 10),
  // BullMQ key prefix; tests use their own so the running worker never sees test jobs.
  prefix: process.env.QUEUE_PREFIX || 'streamtube',
}));
