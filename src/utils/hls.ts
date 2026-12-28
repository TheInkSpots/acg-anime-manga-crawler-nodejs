import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { fileExists } from './downloader.js';
import { logError } from './storage.js';

const execFileAsync = promisify(execFile);

export interface HlsDownloadOptions {
  m3u8Url: string;
  outputPath: string;
  headers?: Record<string, string>;
  source?: string;
}

export async function downloadHlsStream(
  opts: HlsDownloadOptions,
): Promise<'downloaded' | 'skipped' | 'failed'> {
  if (await fileExists(opts.outputPath)) return 'skipped';
  await mkdir(dirname(opts.outputPath), { recursive: true });

  const headerArgs: string[] = [];
  for (const [k, v] of Object.entries(opts.headers ?? {})) {
    if (v) headerArgs.push('--add-header', `${k}:${v}`);
  }

  try {
    await execFileAsync(
      'yt-dlp',
      [
        '--no-warnings',
        '--concurrent-fragments',
        '4',
        ...headerArgs,
        '-o',
        opts.outputPath,
        '--remux-video',
        'mp4',
        opts.m3u8Url,
      ],
      { maxBuffer: 20 * 1024 * 1024 },
    );
    return 'downloaded';
  } catch (ytErr) {
    // Fallback to ffmpeg direct HLS copy if yt-dlp fails on custom playlists
    try {
      const ffHeaders = Object.entries(opts.headers ?? {})
        .filter(([, v]) => Boolean(v))
        .map(([k, v]) => `${k}: ${v}`)
        .join('\r\n');
      const args = [
        '-y',
        ...(ffHeaders ? ['-headers', `${ffHeaders}\r\n`] : []),
        '-i',
        opts.m3u8Url,
        '-c',
        'copy',
        '-bsf:a',
        'aac_adtstoasc',
        opts.outputPath,
      ];
      await execFileAsync('ffmpeg', args, { maxBuffer: 20 * 1024 * 1024 });
      return 'downloaded';
    } catch (ffErr) {
      await logError({
        source: opts.source ?? 'hls',
        stage: 'hls-download',
        url: opts.m3u8Url,
        message: `yt-dlp: ${ytErr instanceof Error ? ytErr.message : String(ytErr)} | ffmpeg: ${
          ffErr instanceof Error ? ffErr.message : String(ffErr)
        }`,
      });
      return 'failed';
    }
  }
}
