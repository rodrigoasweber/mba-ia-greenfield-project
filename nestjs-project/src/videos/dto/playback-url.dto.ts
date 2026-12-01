import { ApiProperty } from '@nestjs/swagger';

export class PlaybackUrlDto {
  @ApiProperty({
    description:
      'Presigned GET served by object storage (supports Range / 206 Partial Content)',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: string;
}
