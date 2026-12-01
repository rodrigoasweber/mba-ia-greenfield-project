import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export async function createTempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'streamtube-media-'));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

/** Generates a small H.264 MP4 test pattern with the system FFmpeg. */
export async function generateTestClip(
  dir: string,
  options: { width: number; height: number; seconds: number },
): Promise<string> {
  const output = join(
    dir,
    `clip-${options.width}x${options.height}-${options.seconds}s.mp4`,
  );
  await execFileAsync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=${options.width}x${options.height}:rate=25`,
    '-t',
    String(options.seconds),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'ultrafast',
    output,
  ]);
  return output;
}

/** Width/height/codec of an image or video file, read with ffprobe. */
export async function probeDimensions(
  file: string,
): Promise<{ width: number; height: number; codec: string }> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-show_entries',
    'stream=width,height,codec_name',
    '-of',
    'json',
    file,
  ]);
  const [stream] = (
    JSON.parse(stdout) as {
      streams: { width: number; height: number; codec_name: string }[];
    }
  ).streams;
  return {
    width: stream.width,
    height: stream.height,
    codec: stream.codec_name,
  };
}
