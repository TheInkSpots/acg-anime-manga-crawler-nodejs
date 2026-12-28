import { join, extname } from 'node:path';
import { readdir } from 'node:fs/promises';
import { Configuration, PlaywrightCrawler } from 'crawlee';
import LZString from 'lz-string';
import {
  CatalogItemSchema,
  MangaMetaSchema,
  type CatalogItem,
  type MangaMeta,
} from '../schemas/media.js';
import { downloadBatch, type DownloadJob } from '../utils/downloader.js';
import {
  DATA_DIR,
  logError,
  readJsonIfExists,
  toDataRelPath,
  upsertCatalogItems,
  writeJsonAtomic,
} from '../utils/storage.js';

const RANK_URL = 'https://m.manhuagui.com/rank/';
const ORIGIN = 'https://m.manhuagui.com';
const DEFAULT_CDN_HOST = 'eu2.hamreus.com';
const USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

export interface DecodedChapterPayload {
  bookId: number;
  chapterId: number;
  chapterName: string;
  images: string[];
  sl: Record<string, string | number>;
}

function encodeBase(num: number, radix: number): string {
  const prefix = num < radix ? '' : encodeBase(Math.floor(num / radix), radix);
  const rem = num % radix;
  return prefix + (rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36));
}

export function decodeManhuaguiChapterHtml(html: string): DecodedChapterPayload | null {
  const match = html.match(
    /\}\('((?:\\'|[^'])*)',(\d+),(\d+),'([^']+)'\['\\x73\\x70\\x6c\\x69\\x63'\]\('\\x7c'\)/,
  );
  if (!match) return null;

  const [, rawPayload, radixStr, countStr, compressedDict] = match;
  const payload = rawPayload.replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const radix = Number(radixStr);
  let count = Number(countStr);
  const decompressed = LZString.decompressFromBase64(compressedDict);
  if (!decompressed) return null;

  const dict = decompressed.split('|');
  const table = new Map<string, string>();
  while (count--) {
    const key = encodeBase(count, radix);
    table.set(key, dict[count] || key);
  }
  const unpacked = payload.replace(/\b\w+\b/g, (token) => table.get(token) ?? token);

  const jsonMatch = unpacked.match(/SMH\.(?:reader|imgData)\((\{[\s\S]*?\})\)/);
  if (!jsonMatch) return null;

  const data = JSON.parse(jsonMatch[1]) as {
    bookId?: number;
    chapterId?: number;
    chapterName?: string;
    images?: string[];
    files?: string[];
    path?: string;
    sl?: Record<string, string | number>;
  };

  const rawImages = data.images ?? (data.files ?? []).map((f) => `${data.path ?? ''}${f}`);
  return {
    bookId: Number(data.bookId ?? 0),
    chapterId: Number(data.chapterId ?? 0),
    chapterName: String(data.chapterName ?? ''),
    images: rawImages,
    sl: data.sl ?? {},
  };
}

export function buildChapterImageUrls(
  payload: DecodedChapterPayload,
  cdnHost = DEFAULT_CDN_HOST,
): string[] {
  const query = new URLSearchParams(
    Object.entries(payload.sl).map(([k, v]) => [k, String(v)]),
  ).toString();
  return payload.images.map((imgPath) => {
    const safePath = imgPath.includes('%') ? imgPath : encodeURI(imgPath);
    const normalized = safePath.startsWith('/') ? safePath : `/${safePath}`;
    return `https://${cdnHost}${normalized}${query ? `?${query}` : ''}`;
  });
}

function toMangaCatalogItem(meta: MangaMeta, comicDir: string): CatalogItem {
  return CatalogItemSchema.parse({
    id: meta.id,
    type: 'manga',
    source: 'manhuagui',
    title: meta.title,
    altTitles: meta.altTitles,
    rank: meta.rank,
    tags: meta.tags,
    sourceUrl: meta.sourceUrl,
    localPath: toDataRelPath(comicDir),
    scrapedAt: meta.scrapedAt,
    extra: {
      comicId: meta.comicId,
      authors: meta.authors,
      status: meta.status,
      chapterCount: meta.chapters.length,
    },
  });
}

async function downloadMangaChapters(
  meta: MangaMeta,
  comicDir: string,
  maxChapters: number,
): Promise<MangaMeta> {
  let changed = false;
  for (const chapter of meta.chapters.slice(0, maxChapters)) {
    if (chapter.images.length === 0) continue;
    const chDir = join(comicDir, `ch-${chapter.chapterId}`);
    const jobs: DownloadJob[] = chapter.images.map((url, idx) => {
      const cleanPath = new URL(url).pathname;
      const ext = extname(cleanPath) || '.webp';
      const fileName = `${String(idx + 1).padStart(3, '0')}${ext}`;
      return {
        url,
        destPath: join(chDir, fileName),
        headers: {
          Referer: chapter.referer ?? `${ORIGIN}/`,
          'User-Agent': USER_AGENT,
        },
      };
    });
    const stats = await downloadBatch(jobs, { concurrency: 2, delayMs: 250, source: 'manhuagui' });
    chapter.localDir = toDataRelPath(chDir);
    changed = true;
    console.log(
      `[manhuagui] ${meta.title} / ${chapter.title}: downloaded=${stats.downloaded} skipped=${stats.skipped} failed=${stats.failed}`,
    );
  }
  if (changed) {
    await writeJsonAtomic(join(comicDir, 'meta.json'), meta);
  }
  return meta;
}

export interface ManhuaguiCrawlOptions {
  limit: number;
  maxChapters: number;
  metadataOnly: boolean;
}

export async function crawlManhuagui(opts: ManhuaguiCrawlOptions): Promise<CatalogItem[]> {
  const metas = new Map<string, MangaMeta>();
  const catalogItems: CatalogItem[] = [];

  const crawler = new PlaywrightCrawler({
    maxConcurrency: 2,
    maxRequestRetries: 2,
    requestHandlerTimeoutSecs: 45,
    configuration: new Configuration({ persistStorage: false }),
    launchContext: {
      launchOptions: { headless: true },
    },
      async requestHandler({ page, request, enqueueLinks }) {
        const label = request.userData.label as string | undefined;

        if (label === 'RANK') {
          await page.waitForSelector('a[href*="/comic/"]', { timeout: 15_000 });
          const ranked = await page.evaluate((limit: number) => {
            const seen = new Set<string>();
            const items: Array<{
              comicId: string;
              rank: number;
              title: string;
              authors: string[];
              tags: string[];
              status?: string;
              coverUrl?: string;
              sourceUrl: string;
            }> = [];

            const links = Array.from(document.querySelectorAll('li > a[href^="/comic/"]'));
            for (const a of links) {
              const href = a.getAttribute('href') ?? '';
              const idMatch = href.match(/^\/comic\/(\d+)\//);
              if (!idMatch || seen.has(idMatch[1])) continue;
              seen.add(idMatch[1]);

              const li = a.parentElement;
              const rankText = li?.querySelector('.rank span')?.textContent?.trim();
              const title = a.querySelector('h3')?.textContent?.trim() || idMatch[1];
              const status = a.querySelector('.thumb i')?.textContent?.trim();
              const img = a.querySelector('img');
              const rawCover = img?.getAttribute('data-src') || img?.getAttribute('src') || '';
              const coverUrl = rawCover.startsWith('//') ? `https:${rawCover}` : rawCover || undefined;

              let authors: string[] = [];
              let tags: string[] = [];
              for (const dl of Array.from(a.querySelectorAll('dl'))) {
                const dt = dl.querySelector('dt')?.textContent?.trim() ?? '';
                const dd = dl.querySelector('dd')?.textContent?.trim() ?? '';
                if (!dd) continue;
                if (dt.includes('作')) authors = dd.split(/[,，/]/).map((s) => s.trim()).filter(Boolean);
                if (dt.includes('类')) tags = dd.split(/[,，/]/).map((s) => s.trim()).filter(Boolean);
              }

              items.push({
                comicId: idMatch[1],
                rank: Number(rankText) || items.length + 1,
                title,
                authors,
                tags,
                status,
                coverUrl,
                sourceUrl: new URL(href, location.origin).toString(),
              });
              if (items.length >= limit) break;
            }
            return items;
          }, opts.limit);

          for (const item of ranked) {
            await crawler.addRequests([
              {
                url: item.sourceUrl,
                userData: { label: 'COMIC', seed: item },
              },
            ]);
          }
          return;
        }

        if (label === 'COMIC') {
          const seed = request.userData.seed as {
            comicId: string;
            rank: number;
            title: string;
            authors: string[];
            tags: string[];
            status?: string;
            coverUrl?: string;
            sourceUrl: string;
          };
          await page.waitForSelector('h1', { timeout: 15_000 });
          const chapters = await page.evaluate((comicId: string) => {
            const seen = new Set<string>();
            const list: Array<{ chapterId: string; title: string; url: string }> = [];
            const re = new RegExp(`^/comic/${comicId}/(\\d+)\\.html`);
            for (const a of Array.from(document.querySelectorAll(`a[href*="/comic/${comicId}/"]`))) {
              const href = a.getAttribute('href') ?? '';
              const m = href.match(re);
              if (!m || seen.has(m[1])) continue;
              seen.add(m[1]);
              list.push({
                chapterId: m[1],
                title: a.textContent?.trim() || `Chapter ${m[1]}`,
                url: new URL(href, location.origin).toString(),
              });
            }
            return list;
          }, seed.comicId);

          const meta: MangaMeta = MangaMetaSchema.parse({
            id: `manhuagui:${seed.comicId}`,
            comicId: seed.comicId,
            title: seed.title,
            altTitles: [],
            rank: seed.rank,
            authors: seed.authors,
            tags: seed.tags,
            status: seed.status,
            coverUrl: seed.coverUrl,
            sourceUrl: seed.sourceUrl,
            chapters: chapters.map((c) => ({ ...c, images: [] })),
            scrapedAt: new Date().toISOString(),
          });
          metas.set(seed.comicId, meta);

          const toInspect = chapters.slice(0, opts.maxChapters);
          for (const ch of toInspect) {
            await crawler.addRequests([
              {
                url: ch.url,
                userData: { label: 'CHAPTER', comicId: seed.comicId, chapterId: ch.chapterId },
              },
            ]);
          }
          void enqueueLinks;
          return;
        }

        if (label === 'CHAPTER') {
          const comicId = String(request.userData.comicId);
          const chapterId = String(request.userData.chapterId);
          await page.waitForLoadState('domcontentloaded');
          const html = await page.content();

          // Grab live CDN host from rendered manga img if available
          const liveHost = await page
            .evaluate(() => {
              const img = Array.from(document.querySelectorAll('img')).find((el) =>
                el.src.includes('hamreus.com'),
              );
              return img ? new URL(img.src).host : null;
            })
            .catch(() => null);

          const decoded = decodeManhuaguiChapterHtml(html);
          const meta = metas.get(comicId);
          if (!meta) return;

          const chapter = meta.chapters.find((c) => c.chapterId === chapterId);
          if (!chapter) return;

          if (!decoded) {
            await logError({
              source: 'manhuagui',
              stage: 'decode-chapter',
              url: request.url,
              message: 'Failed to decode packed SMH.reader payload',
            });
            return;
          }

          chapter.images = buildChapterImageUrls(decoded, liveHost ?? DEFAULT_CDN_HOST);
          chapter.pageCount = chapter.images.length;
          chapter.referer = `${ORIGIN}/`;
        }
      },
      async failedRequestHandler({ request }, error) {
        await logError({
          source: 'manhuagui',
          stage: 'crawl',
          url: request.url,
          message: error instanceof Error ? error.message : String(error),
        });
      },
  });

  await crawler.run([{ url: RANK_URL, userData: { label: 'RANK' } }]);

  for (const meta of metas.values()) {
    const parsed = MangaMetaSchema.safeParse(meta);
    if (!parsed.success) {
      await logError({
        source: 'manhuagui',
        stage: 'validate',
        url: meta.sourceUrl,
        message: parsed.error.message,
      });
      continue;
    }
    const comicDir = join(DATA_DIR, 'manga', `manhuagui-${parsed.data.comicId}`);
    await writeJsonAtomic(join(comicDir, 'meta.json'), parsed.data);

    const finalMeta = opts.metadataOnly
      ? parsed.data
      : await downloadMangaChapters(parsed.data, comicDir, opts.maxChapters);

    catalogItems.push(toMangaCatalogItem(finalMeta, comicDir));
  }

  if (catalogItems.length > 0) {
    await upsertCatalogItems(catalogItems);
  }
  console.log(`[manhuagui] Saved ${catalogItems.length} manga item(s)`);
  return catalogItems;
}

export async function downloadManhuaguiSaved(opts: { limit: number; maxChapters: number }): Promise<void> {
  const mangaRoot = join(DATA_DIR, 'manga');
  let dirs;
  try {
    dirs = await readdir(mangaRoot, { withFileTypes: true });
  } catch {
    console.log('[manhuagui] No saved manga metadata found. Run `crawl --source manhuagui` first.');
    return;
  }

  const catalogUpdates: CatalogItem[] = [];
  for (const d of dirs.filter((e) => e.isDirectory()).slice(0, opts.limit)) {
    const comicDir = join(mangaRoot, d.name);
    const raw = await readJsonIfExists<unknown>(join(comicDir, 'meta.json'));
    const parsed = MangaMetaSchema.safeParse(raw);
    if (!parsed.success) continue;
    const updated = await downloadMangaChapters(parsed.data, comicDir, opts.maxChapters);
    catalogUpdates.push(toMangaCatalogItem(updated, comicDir));
  }

  if (catalogUpdates.length > 0) {
    await upsertCatalogItems(catalogUpdates);
  }
}
