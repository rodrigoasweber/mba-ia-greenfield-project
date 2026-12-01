import { ApiProperty } from '@nestjs/swagger';
import {
  VideoProcessingStatus,
  VideoPublicationStatus,
} from '../entities/video.entity';

export class PresignedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description:
      'Presigned UploadPart URL — PUT the part bytes here and keep the returned ETag header.',
  })
  url: string;
}

export class UploadPartsDto {
  @ApiProperty({
    format: 'date-time',
    description: 'Instant when the URLs stop working.',
  })
  expiresAt: string;

  @ApiProperty({ type: [PresignedPartDto] })
  parts: PresignedPartDto[];
}

export class UploadSessionDto extends UploadPartsDto {
  @ApiProperty({ description: 'Storage multipart UploadId.' })
  uploadId: string;

  @ApiProperty({ example: 67108864, description: 'Bytes per part (64 MiB).' })
  partSize: number;

  @ApiProperty({ example: 160 })
  partCount: number;
}

export class VideoUploadResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ', pattern: '^[A-Za-z0-9_-]{11}$' })
  publicId: string;

  @ApiProperty({ example: 'aula' })
  title: string;

  @ApiProperty({
    enum: VideoProcessingStatus,
    example: VideoProcessingStatus.UPLOADING,
  })
  processingStatus: VideoProcessingStatus;

  @ApiProperty({
    enum: VideoPublicationStatus,
    example: VideoPublicationStatus.DRAFT,
  })
  publicationStatus: VideoPublicationStatus;

  @ApiProperty({ type: UploadSessionDto })
  upload: UploadSessionDto;
}
