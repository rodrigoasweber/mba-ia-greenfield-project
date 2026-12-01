import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CreateVideoUploadDto } from './dto/create-video-upload.dto';
import { PlaybackUrlDto } from './dto/playback-url.dto';
import { RefreshUploadPartsDto } from './dto/refresh-upload-parts.dto';
import { VideoDetailsDto } from './dto/video-details.dto';
import {
  UploadPartsDto,
  VideoUploadResponseDto,
} from './dto/video-upload-response.dto';
import { VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };

const VideoNotFoundResponse = () =>
  ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: errorSchema,
  });

const VideoNotReadyResponse = () =>
  ApiResponse({
    status: 409,
    description: 'Video is uploading, processing or failed (VIDEO_NOT_READY)',
    schema: errorSchema,
  });

const PublicIdParam = () =>
  ApiParam({
    name: 'publicId',
    description: 'Unique 11-character public identifier of the video',
    example: 'dQw4w9WgXcQ',
  });

@ApiTags('videos')
@ApiBearerAuth('access-token')
@ApiResponse({
  status: 401,
  description: 'Missing or invalid access token',
  schema: errorSchema,
})
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Pre-registers the video as a draft on the caller’s channel and opens a multipart upload directly to object storage. ' +
      'The client PUTs each part to its presigned URL (bytes never pass through the API) and keeps the ETags for completion.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; one presigned URL per part',
    type: VideoUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (VALIDATION_ERROR)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'The user has no channel (CHANNEL_NOT_FOUND)',
    schema: errorSchema,
  })
  async createUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoUploadDto,
  ): Promise<VideoUploadResponseDto> {
    return this.videosService.createDraftUpload(user.sub, dto);
  }

  @Post(':publicId/upload/parts')
  @HttpCode(HttpStatus.OK)
  @PublicIdParam()
  @ApiOperation({
    summary: 'Re-issue presigned part URLs',
    description:
      'Signs new UploadPart URLs for the given part numbers (URLs expire after 1 hour).',
  })
  @ApiResponse({
    status: 200,
    description: 'Fresh presigned URLs',
    type: UploadPartsDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed (VALIDATION_ERROR)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not uploading (INVALID_UPLOAD_STATE)',
    schema: errorSchema,
  })
  async refreshUploadParts(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: RefreshUploadPartsDto,
  ): Promise<UploadPartsDto> {
    return this.videosService.refreshUploadParts(user.sub, publicId, dto);
  }

  @Post(':publicId/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @PublicIdParam()
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Assembles the uploaded parts (ETags from each part PUT), verifies the stored size against the declared size, ' +
      'marks the video as processing and enqueues metadata extraction and thumbnail generation.',
  })
  @ApiResponse({
    status: 202,
    description: 'Upload accepted; processing enqueued',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed (VALIDATION_ERROR) or storage rejected the parts (INVALID_UPLOAD_PARTS)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found or not owned by the caller (VIDEO_NOT_FOUND)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not uploading (INVALID_UPLOAD_STATE)',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 422,
    description:
      'Stored size differs from the declared size; video marked failed (UPLOAD_SIZE_MISMATCH)',
    schema: errorSchema,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, publicId, dto);
  }

  @Get(':publicId')
  @PublicIdParam()
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the processing state and metadata of a video owned by the caller, ' +
      'with a presigned thumbnail URL (1 hour) once processing has generated it.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video details',
    type: VideoDetailsDto,
  })
  @VideoNotFoundResponse()
  async findOne(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoDetailsDto> {
    return this.videosService.getOwnedVideo(user.sub, publicId);
  }

  @Get(':publicId/stream')
  @PublicIdParam()
  @ApiOperation({
    summary: 'Get a streaming URL',
    description:
      'Returns a presigned GET URL (1 hour) for a ready video. Object storage serves the bytes directly ' +
      'and answers Range requests with 206 Partial Content, so players can seek.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned streaming URL',
    type: PlaybackUrlDto,
  })
  @VideoNotFoundResponse()
  @VideoNotReadyResponse()
  async stream(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<PlaybackUrlDto> {
    return this.videosService.getStreamUrl(user.sub, publicId);
  }

  @Get(':publicId/download')
  @PublicIdParam()
  @ApiOperation({
    summary: 'Get a download URL',
    description:
      'Returns a presigned GET URL (1 hour) for a ready video whose response carries ' +
      'Content-Disposition: attachment with the original file name.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: PlaybackUrlDto,
  })
  @VideoNotFoundResponse()
  @VideoNotReadyResponse()
  async download(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<PlaybackUrlDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }
}
