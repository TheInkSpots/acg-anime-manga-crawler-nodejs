import { access, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { logError } from './storage.js';

export interface DownloadJob {
  url: string;
  destPath: string;
  headers?: Record<string, string>;
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function downloadFile(
  job: DownloadJob,
  opts: { retries?: number; source?: string } = {},
): Promise<'downloaded' | 'skipped' | 'failed'> {
  if (await fileExists(job.destPath)) return 'skipped';

  const retries = opts.retries ?? 3;
  const source = opts.source ?? 'downloader';

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(job.url, { headers: job.headers });
      if (!res.ok) {
        if (attempt === retries || res.status === 404 || res.status === 403) {
          await logError({
            source,
            stage: 'download',
            url: job.url,
            message: `HTTP ${res.status} ${res.statusText}`,
          });
          return 'failed';
        }
        await sleep(500 * attempt);
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      await mkdir(dirname(job.destPath), { recursive: true });
      await writeFile(job.destPath, buf);
      return 'downloaded';
    } catch (err) {
      if (attempt === retries) {
        await logError({
          source,
          stage: 'download',
          url: job.url,
          message: err instanceof Error ? err.message : String(err),
        });
        return 'failed';
      }
      await sleep(500 * attempt);
    }
  }
  return 'failed';
}

export async function downloadBatch(
  jobs: DownloadJob[],
  opts: { concurrency?: number; delayMs?: number; source?: string } = {},
): Promise<{ downloaded: number; skipped: number; failed: number }> {
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 2, 4));
  const delayMs = opts.delayMs ?? 250;
  let index = 0;
  const stats = { downloaded: 0, skipped: 0, failed: 0 };

  async function worker(): Promise<void> {
    while (index < jobs.length) {
      const job = jobs[index++];
      const result = await downloadFile(job, { source: opts.source });
      stats[result]++;
      if (result === 'downloaded' && delayMs > 0) {
        await sleep(delayMs + Math.floor(Math.random() * 200));
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, jobs.length) }, () => worker()));
  return stats;
}
