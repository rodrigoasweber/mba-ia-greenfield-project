/**
 * Jest setupFile (runs after dotenv/config). Test runs use their own BullMQ key
 * prefix so the always-on `video-worker` container never consumes test jobs and
 * test runs never see development jobs.
 */
process.env.QUEUE_PREFIX = 'streamtube-test';
