import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import {
  AnimeChannelSchema,
  CatalogItemSchema,
  type AnimeChannel,
  type CatalogItem,
} from '../schemas/media.js';
import {
  DATA_DIR,
  logError,
  readJsonIfExists,
  toDataRelPath,
  upsertCatalogItems,
  writeJsonAtomic,
} from '../utils/storage.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_YOUTUBE_CHANNEL = 'https://www.youtube.com/@MuseHK/videos';

interface YtDlpEntry {
  id?: string;
  title?: string;
  url?: string;
  view_count?: number | null;
  duration?: number | null;
  upload_date?: string | null;
}

interface YtDlpPlaylist {
  title?: string;
  channel?: string;
  uploader?: string;
  webpage_url?: string;
  entries?: YtDlpEntry[];
}

export function deriveChannelSlug(channelUrl: string): string {
  const url = new URL(channelUrl);
  const parts = url.pathname.split('/').filter(Boolean);
  const handle = parts.find((p) => p.startsWith('@')) ?? parts[0] ?? 'channel';
  return handle.replace(/^@/, '').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

function toAnimeCatalogItems(channel: AnimeChannel, channelDir: string): CatalogItem[] {
  return channel.videos.map((v) =>
    CatalogItemSchema.parse({
      id: v.id,
      type: 'anime',
      source: 'youtube',
      title: v.title,
      altTitles: [],
      rank: v.rank,
      tags: [channel.channelTitle, channel.channelSlug],
      sourceUrl: v.sourceUrl,
      localPath: v.localPath ?? toDataRelPath(channelDir),
      scrapedAt: v.scrapedAt,
      extra: {
        videoId: v.videoId,
        channelSlug: channel.channelSlug,
        viewCount: v.viewCount,
        duration: v.duration,
      },
    }),
  );
}

async function downloadChannelVideos(
  channel: AnimeChannel,
  channelDir: string,
  limit: number,
): Promise<AnimeChannel> {
  const videosDir = join(channelDir, 'videos');
  const archivePath = join(channelDir, 'archive.txt');
  await mkdir(videosDir, { recursive: true });

  for (const video of channel.videos.slice(0, limit)) {
    try {
      await execFileAsync(
        'yt-dlp',
        [
          '--no-warnings',
          '--download-archive',
          archivePath,
          '-f',
          'bv*+ba/b',
          '--merge-output-format',
          'mp4',
          '-o',
          join(videosDir, '%(id)s.%(ext)s'),
          video.sourceUrl,
        ],
        { maxBuffer: 20 * 1024 * 1024 },
      );
      video.localPath = toDataRelPath(join(videosDir, `${video.videoId}.mp4`));
      console.log(`[youtube] Downloaded/verified ${video.videoId} (${video.title})`);
    } catch (err) {
      await logError({
        source: 'youtube',
        stage: 'download',
        url: video.sourceUrl,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await writeJsonAtomic(join(channelDir, 'channel.json'), channel);
  return channel;
}

export interface YoutubeCrawlOptions {
  channelUrl: string;
  limit: number;
  metadataOnly: boolean;
}

export async function crawlYoutube(opts: YoutubeCrawlOptions): Promise<CatalogItem[]> {
  const channelSlug = deriveChannelSlug(opts.channelUrl);
  const channelDir = join(DATA_DIR, 'anime', channelSlug);
  // shortcut: scans top 5x recent videos before ranking by view_count; pass a larger --limit or remove --playlist-end to scan an entire channel
  const scanLimit = Math.max(opts.limit * 5, 30);

  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      'yt-dlp',
      [
        '--flat-playlist',
        '--dump-single-json',
        '--no-warnings',
        '--playlist-end',
        String(scanLimit),
        opts.channelUrl,
      ],
      { maxBuffer: 50 * 1024 * 1024 },
    ));
  } catch (err) {
    await logError({
      source: 'youtube',
      stage: 'metadata',
      url: opts.channelUrl,
      message: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  const raw = JSON.parse(stdout) as YtDlpPlaylist;
  const now = new Date().toISOString();
  const entries = (raw.entries ?? []).filter((e): e is YtDlpEntry & { id: string } => Boolean(e.id));

  entries.sort((a, b) => (b.view_count ?? -1) - (a.view_count ?? -1));
  const top = entries.slice(0, opts.limit);

  const channel = AnimeChannelSchema.parse({
    channelSlug,
    channelTitle: raw.channel ?? raw.uploader ?? raw.title ?? channelSlug,
    channelUrl: raw.webpage_url ?? opts.channelUrl,
    scrapedAt: now,
    videos: top.map((e, idx) => ({
      id: `youtube:${e.id}`,
      videoId: e.id,
      title: e.title?.trim() || e.id,
      rank: idx + 1,
      viewCount: typeof e.view_count === 'number' && e.view_count >= 0 ? Math.round(e.view_count) : undefined,
      duration: typeof e.duration === 'number' && e.duration >= 0 ? e.duration : undefined,
      uploadDate: e.upload_date ?? undefined,
      sourceUrl: `https://www.youtube.com/watch?v=${e.id}`,
      scrapedAt: now,
    })),
  });

  await writeJsonAtomic(join(channelDir, 'channel.json'), channel);

  const finalChannel = opts.metadataOnly
    ? channel
    : await downloadChannelVideos(channel, channelDir, opts.limit);

  const catalogItems = toAnimeCatalogItems(finalChannel, channelDir);
  if (catalogItems.length > 0) {
    await upsertCatalogItems(catalogItems);
  }
  console.log(`[youtube] Saved ${catalogItems.length} video(s) from ${channel.channelTitle}`);
  return catalogItems;
}

export async function downloadYoutubeSaved(opts: { channelUrl: string; limit: number }): Promise<void> {
  const channelSlug = deriveChannelSlug(opts.channelUrl);
  const channelDir = join(DATA_DIR, 'anime', channelSlug);
  const raw = await readJsonIfExists<unknown>(join(channelDir, 'channel.json'));
  const parsed = AnimeChannelSchema.safeParse(raw);
  if (!parsed.success) {
    console.log(`[youtube] No saved channel.json for ${channelSlug}. Run crawl first.`);
    return;
  }
  const updated = await downloadChannelVideos(parsed.data, channelDir, opts.limit);
  await upsertCatalogItems(toAnimeCatalogItems(updated, channelDir));
}
