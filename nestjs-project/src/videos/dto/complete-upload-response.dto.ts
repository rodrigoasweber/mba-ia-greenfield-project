import { ApiProperty } from '@nestjs/swagger';
import { VideoProcessingStatus } from '../entities/video.entity';

export class CompleteUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ', pattern: '^[A-Za-z0-9_-]{11}$' })
  publicId: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.PROCESSING,
  })
  processingStatus: VideoProcessingStatus;
}
