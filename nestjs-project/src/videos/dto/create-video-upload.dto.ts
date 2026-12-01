import {
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { VIDEO_CONTENT_TYPE_PATTERN, VIDEO_UPLOAD } from '../videos.constants';

export class CreateVideoUploadDto {
  /** Defaults to `fileName` without its extension. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  title?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName: string;

  /** Declared size in bytes; verified against storage on completion. */
  @IsInt()
  @Min(1)
  @Max(VIDEO_UPLOAD.MAX_SIZE_BYTES)
  sizeBytes: number;

  @IsString()
  @Matches(VIDEO_CONTENT_TYPE_PATTERN, {
    message: 'contentType must be a video/* MIME type',
  })
  contentType: string;
}
