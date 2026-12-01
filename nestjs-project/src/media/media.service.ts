import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Injectable } from '@nestjs/common';
import { MEDIA_LIMITS, THUMBNAIL } from './media.constants';
import { MediaProbeError } from './media.errors';

const execFileAsync = promisify(execFile);

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
  /** Raw ffprobe document (`format` + `streams`), persisted as jsonb. */
  raw: Record<string, unknown>;
}

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
}

interface FfprobeOutput {
  format?: { duration?: string };
  streams?: FfprobeStream[];
}

/**
 * Thin wrapper over the system FFmpeg binaries (phase-03-videos/TD-10).
 * Inputs are URLs (presigned GET) or paths; FFmpeg reads them with ranged
 * requests, so large files are never downloaded in full (TD-11).
 * Binaries are invoked with execFile — no shell, no interpolation.
 */
@Injectable()
export class MediaService {
  async probe(input: string): Promise<ProbeResult> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        'ffprobe',
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          input,
        ],
        {
          timeout: MEDIA_LIMITS.PROBE_TIMEOUT_MS,
          maxBuffer: MEDIA_LIMITS.PROBE_MAX_BUFFER_BYTES,
        },
      ));
    } catch (error) {
      throw new MediaProbeError(
        `ffprobe failed: ${(error as Error).message.split('\n')[0]}`,
      );
    }

    let parsed: FfprobeOutput;
    try {
      parsed = JSON.parse(stdout) as FfprobeOutput;
    } catch {
      throw new MediaProbeError('ffprobe returned invalid JSON');
    }

    const video = parsed.streams?.find(
      (stream) => stream.codec_type === 'video',
    );
    if (!video?.width || !video.height) {
      throw new MediaProbeError('input has no video stream');
    }

    const durationSeconds = Number(
      parsed.format?.duration ?? video.duration ?? NaN,
    );
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      throw new MediaProbeError('input has no positive duration');
    }

    return {
      durationSeconds,
      width: video.width,
      height: video.height,
      raw: { format: parsed.format ?? {}, streams: parsed.streams ?? [] },
    };
  }

  /** One JPEG frame at `offsetSeconds`, scaled down to ≤1280px wide (never upscaled). */
  async extractThumbnail(
    input: string,
    offsetSeconds: number,
  ): Promise<Buffer> {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        offsetSeconds.toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(${THUMBNAIL.MAX_WIDTH},iw)':-2`,
        '-q:v',
        THUMBNAIL.JPEG_QSCALE,
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        timeout: MEDIA_LIMITS.THUMBNAIL_TIMEOUT_MS,
        maxBuffer: MEDIA_LIMITS.THUMBNAIL_MAX_BUFFER_BYTES,
      },
    );
    if (stdout.length === 0) {
      throw new Error('ffmpeg produced an empty thumbnail');
    }
    return stdout;
  }
}
