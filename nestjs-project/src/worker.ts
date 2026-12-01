import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { VIDEO_PROCESSING_QUEUE } from './video-processing/video-processing.constants';
import { WorkerModule } from './worker.module';

/** Standalone video worker: no HTTP server, consumes the processing queue. */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  app.enableShutdownHooks();
  Logger.log(
    `Video worker connected to queue "${VIDEO_PROCESSING_QUEUE}"`,
    'Worker',
  );
}
void bootstrap();
