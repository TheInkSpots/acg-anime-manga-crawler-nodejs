import { mkdir, readFile, rename, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  AnimeChannelSchema,
  CatalogFileSchema,
  CatalogItemSchema,
  MangaMetaSchema,
  MovieMetaSchema,
  type CatalogItem,
} from '../schemas/media.js';
import { readdir } from 'node:fs/promises';

export const DATA_DIR = join(process.cwd(), 'data');
export const CATALOG_PATH = join(DATA_DIR, 'catalog.json');
export const ERRORS_PATH = join(DATA_DIR, 'errors.ndjson');

export async function writeJsonAtomic(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

export async function readJsonIfExists<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function logError(entry: {
  source: string;
  stage: string;
  url?: string;
  message: string;
}): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const line = JSON.stringify({ timestamp: new Date().toISOString(), ...entry });
  await appendFile(ERRORS_PATH, `${line}\n`, 'utf8');
}

export async function readCatalog(catalogPath = CATALOG_PATH): Promise<CatalogItem[]> {
  const raw = await readJsonIfExists<unknown>(catalogPath);
  if (!raw) return [];
  return CatalogFileSchema.parse(raw);
}

export async function upsertCatalogItems(
  items: CatalogItem[],
  catalogPath = CATALOG_PATH,
): Promise<CatalogItem[]> {
  const existing = await readCatalog(catalogPath);
  const byId = new Map<string, CatalogItem>(existing.map((item) => [item.id, item]));
  for (const raw of items) {
    const valid = CatalogItemSchema.parse(raw);
    byId.set(valid.id, valid);
  }
  const merged = Array.from(byId.values()).sort((a, b) => {
    if (a.source !== b.source) return a.source.localeCompare(b.source);
    return (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER);
  });
  await writeJsonAtomic(catalogPath, merged);
  return merged;
}

export function toDataRelPath(absPath: string, dataDir = DATA_DIR): string {
  return relative(dataDir, absPath).split('\\').join('/');
}

async function walkJsonFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await walkJsonFiles(full)));
    } else if (entry.isFile() && (entry.name === 'meta.json' || entry.name === 'channel.json')) {
      results.push(full);
    }
  }
  return results;
}

export async function rebuildCatalogIndex(dataDir = DATA_DIR): Promise<CatalogItem[]> {
  const items: CatalogItem[] = [];

  for (const file of await walkJsonFiles(join(dataDir, 'manga'))) {
    const raw = await readJsonIfExists<unknown>(file);
    const parsed = MangaMetaSchema.safeParse(raw);
    if (!parsed.success) {
      await logError({ source: 'manhuagui', stage: 'index', url: file, message: parsed.error.message });
      continue;
    }
    const m = parsed.data;
    items.push(
      CatalogItemSchema.parse({
        id: m.id,
        type: 'manga',
        source: 'manhuagui',
        title: m.title,
        altTitles: m.altTitles,
        rank: m.rank,
        tags: m.tags,
        sourceUrl: m.sourceUrl,
        localPath: toDataRelPath(dirname(file), dataDir),
        scrapedAt: m.scrapedAt,
        extra: {
          comicId: m.comicId,
          authors: m.authors,
          status: m.status,
          chapterCount: m.chapters.length,
        },
      }),
    );
  }

  for (const file of await walkJsonFiles(join(dataDir, 'anime'))) {
    const raw = await readJsonIfExists<unknown>(file);
    const parsed = AnimeChannelSchema.safeParse(raw);
    if (!parsed.success) {
      await logError({ source: 'youtube', stage: 'index', url: file, message: parsed.error.message });
      continue;
    }
    const ch = parsed.data;
    for (const v of ch.videos) {
      items.push(
        CatalogItemSchema.parse({
          id: v.id,
          type: 'anime',
          source: 'youtube',
          title: v.title,
          altTitles: [],
          rank: v.rank,
          tags: [ch.channelTitle, ch.channelSlug],
          sourceUrl: v.sourceUrl,
          localPath: v.localPath ?? toDataRelPath(dirname(file), dataDir),
          scrapedAt: v.scrapedAt,
          extra: {
            videoId: v.videoId,
            channelSlug: ch.channelSlug,
            viewCount: v.viewCount,
            duration: v.duration,
          },
        }),
      );
    }
  }

  for (const file of await walkJsonFiles(join(dataDir, 'movies'))) {
    const raw = await readJsonIfExists<unknown>(file);
    const parsed = MovieMetaSchema.safeParse(raw);
    if (!parsed.success) {
      await logError({ source: 'mvffm', stage: 'index', url: file, message: parsed.error.message });
      continue;
    }
    const mv = parsed.data;
    items.push(
      CatalogItemSchema.parse({
        id: mv.id,
        type: 'movie',
        source: 'mvffm',
        title: mv.title,
        altTitles: mv.altTitles,
        rank: mv.rank,
        tags: mv.tags,
        sourceUrl: mv.sourceUrl,
        localPath: mv.localPath ?? toDataRelPath(dirname(file), dataDir),
        scrapedAt: mv.scrapedAt,
        extra: {
          slug: mv.slug,
          m3u8Url: mv.m3u8Url,
          hasStream: Boolean(mv.m3u8Url),
        },
      }),
    );
  }

  const catalogPath = join(dataDir, 'catalog.json');
  await writeJsonAtomic(catalogPath, items);
  return items;
}
