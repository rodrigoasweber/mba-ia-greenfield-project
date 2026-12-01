import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MediaModule } from '../media/media.module';
import { StorageModule } from '../storage/storage.module';
import { UsersModule } from '../users/users.module';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessingModule } from './video-processing.module';
import { VideoProcessingService } from './video-processing.service';
import { AbandonedUploadSweeper } from './abandoned-upload.sweeper';
import { ReconciliationService } from './reconciliation.service';
import { VideoMaintenanceScheduler } from './video-maintenance.scheduler';
import { VideoProcessor } from './video.processor';

/**
 * Consumer side of video processing. Imported only by the worker app; importing
 * it in the API would start a second consumer inside the HTTP process.
 * UsersModule brings User/Channel metadata required by Video's relations.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([Video]),
    UsersModule,
    StorageModule,
    MediaModule,
    VideoProcessingModule,
  ],
  providers: [
    VideoProcessingService,
    ReconciliationService,
    AbandonedUploadSweeper,
    VideoMaintenanceScheduler,
    VideoProcessor,
  ],
  exports: [VideoProcessingService],
})
export class VideoWorkerModule {}
