import { join } from 'node:path';
import { readdir } from 'node:fs/promises';
import { Configuration, PlaywrightCrawler } from 'crawlee';
import {
  CatalogItemSchema,
  MovieMetaSchema,
  type CatalogItem,
  type MovieMeta,
} from '../schemas/media.js';
import { downloadHlsStream } from '../utils/hls.js';
import {
  DATA_DIR,
  logError,
  readJsonIfExists,
  toDataRelPath,
  upsertCatalogItems,
  writeJsonAtomic,
} from '../utils/storage.js';

const HOME_URL = 'https://www.mvffm.net/home/';
const MOVIES_ROOT = join(DATA_DIR, 'movies', 'mvffm');

interface CapturedStream {
  url: string;
  headers: Record<string, string>;
}

function toMovieCatalogItem(meta: MovieMeta, movieDir: string): CatalogItem {
  return CatalogItemSchema.parse({
    id: meta.id,
    type: 'movie',
    source: 'mvffm',
    title: meta.title,
    altTitles: meta.altTitles,
    rank: meta.rank,
    tags: meta.tags,
    sourceUrl: meta.sourceUrl,
    localPath: meta.localPath ?? toDataRelPath(movieDir),
    scrapedAt: meta.scrapedAt,
    extra: {
      slug: meta.slug,
      m3u8Url: meta.m3u8Url,
      m3u8Urls: meta.m3u8Urls,
      headers: meta.headers,
    },
  });
}

function pickPreferredM3u8(streams: CapturedStream[]): CapturedStream | undefined {
  if (streams.length === 0) return undefined;
  // Prefer media/variant playlist if captured alongside master, else first captured
  return streams.find((s) => s.url.includes('hls/index.m3u8')) ?? streams[0];
}

export interface MvffmCrawlOptions {
  limit: number;
  metadataOnly: boolean;
}

export async function crawlMvffm(opts: MvffmCrawlOptions): Promise<CatalogItem[]> {
  const results: MovieMeta[] = [];
  const capturedByPage = new WeakMap<object, CapturedStream[]>();

  const crawler = new PlaywrightCrawler({
    maxConcurrency: 2,
    maxRequestRetries: 2,
    requestHandlerTimeoutSecs: 60,
    configuration: new Configuration({ persistStorage: false }),
    launchContext: {
      launchOptions: { headless: true },
    },
      preNavigationHooks: [
        ({ page }) => {
          const streams: CapturedStream[] = [];
          capturedByPage.set(page, streams);
          page.on('response', (res) => {
            const url = res.url();
            if (!/\.m3u8(\?|$)/i.test(url)) return;
            if (streams.some((s) => s.url === url)) return;
            const reqHeaders = res.request().headers();
            const headers: Record<string, string> = {};
            if (reqHeaders['referer']) headers['Referer'] = reqHeaders['referer'];
            if (reqHeaders['origin']) headers['Origin'] = reqHeaders['origin'];
            if (reqHeaders['user-agent']) headers['User-Agent'] = reqHeaders['user-agent'];
            streams.push({ url, headers });
          });
        },
      ],
      async requestHandler({ page, request }) {
        const label = request.userData.label as string | undefined;

        if (label === 'HOME') {
          await page.waitForSelector('article.item.movies a[href*="/movies/"]', {
            state: 'attached',
            timeout: 15_000,
          });
          const movies = await page.evaluate((limit: number) => {
            const seen = new Set<string>();
            const list: Array<{
              slug: string;
              title: string;
              posterUrl?: string;
              sourceUrl: string;
              rank: number;
            }> = [];

            for (const article of Array.from(document.querySelectorAll('article.item.movies'))) {
              const link = article.querySelector('a[href*="/movies/"]');
              const href = link?.getAttribute('href') ?? '';
              const m = href.match(/\/movies\/([^/?#]+)\/?$/);
              if (!m || seen.has(m[1])) continue;
              seen.add(m[1]);

              const img = article.querySelector('img');
              const title =
                article.querySelector('h3 a, .data h3')?.textContent?.trim() ||
                img?.getAttribute('alt')?.trim() ||
                m[1];
              const posterUrl =
                img?.getAttribute('data-lazy-src') || img?.getAttribute('src') || undefined;

              list.push({
                slug: m[1],
                title,
                posterUrl: posterUrl?.startsWith('http') ? posterUrl : undefined,
                sourceUrl: new URL(href, location.origin).toString(),
                rank: list.length + 1,
              });
              if (list.length >= limit) break;
            }
            return list;
          }, opts.limit);

          for (const mv of movies) {
            await crawler.addRequests([
              {
                url: mv.sourceUrl,
                userData: { label: 'MOVIE', seed: mv },
              },
            ]);
          }
          return;
        }

        if (label === 'MOVIE') {
          const seed = request.userData.seed as {
            slug: string;
            title: string;
            posterUrl?: string;
            sourceUrl: string;
            rank: number;
          };
          const streams = capturedByPage.get(page) ?? [];

          await page.waitForLoadState('domcontentloaded');
          const deadline = Date.now() + 8_000;
          let clickedOption = false;
          while (streams.length === 0 && Date.now() < deadline) {
            if (!clickedOption && Date.now() > deadline - 5_000) {
              clickedOption = true;
              const opt = page.locator('#playeroptionsul li.dooplay_player_option').first();
              if (await opt.count()) {
                await opt.click().catch(() => undefined);
              }
            }
            await page.waitForTimeout(400);
          }

          const details = await page.evaluate(() => ({
            title: document.querySelector('h1')?.textContent?.trim() || '',
            tags: Array.from(document.querySelectorAll('.sgeneros a'))
              .map((a) => a.textContent?.trim() ?? '')
              .filter(Boolean),
          }));

          const chosen = pickPreferredM3u8(streams);
          if (!chosen) {
            await logError({
              source: 'mvffm',
              stage: 'm3u8-intercept',
              url: request.url,
              message: 'No .m3u8 playlist intercepted within timeout',
            });
          }

          const meta = MovieMetaSchema.parse({
            id: `mvffm:${seed.slug}`,
            slug: seed.slug,
            title: details.title || seed.title,
            altTitles: details.title && details.title !== seed.title ? [seed.title] : [],
            rank: seed.rank,
            tags: details.tags,
            posterUrl: seed.posterUrl,
            sourceUrl: seed.sourceUrl,
            m3u8Url: chosen?.url,
            m3u8Urls: streams.map((s) => s.url),
            headers: chosen?.headers ?? { Referer: seed.sourceUrl },
            scrapedAt: new Date().toISOString(),
          });

          results.push(meta);
        }
      },
      async failedRequestHandler({ request }, error) {
        await logError({
          source: 'mvffm',
          stage: 'crawl',
          url: request.url,
          message: error instanceof Error ? error.message : String(error),
        });
      },
  });

  await crawler.run([{ url: HOME_URL, userData: { label: 'HOME' } }]);

  const catalogItems: CatalogItem[] = [];
  for (const meta of results) {
    const movieDir = join(MOVIES_ROOT, meta.slug);
    if (!opts.metadataOnly && meta.m3u8Url) {
      const videoPath = join(movieDir, 'video.mp4');
      const status = await downloadHlsStream({
        m3u8Url: meta.m3u8Url,
        outputPath: videoPath,
        headers: meta.headers,
        source: 'mvffm',
      });
      if (status !== 'failed') {
        meta.localPath = toDataRelPath(videoPath);
      }
      console.log(`[mvffm] ${meta.title}: hls=${status}`);
    }
    await writeJsonAtomic(join(movieDir, 'meta.json'), meta);
    catalogItems.push(toMovieCatalogItem(meta, movieDir));
  }

  await writeJsonAtomic(join(MOVIES_ROOT, 'catalog.json'), results);
  if (catalogItems.length > 0) {
    await upsertCatalogItems(catalogItems);
  }
  console.log(`[mvffm] Saved ${catalogItems.length} movie(s)`);
  return catalogItems;
}

export async function downloadMvffmSaved(opts: { limit: number }): Promise<void> {
  let entries;
  try {
    entries = await readdir(MOVIES_ROOT, { withFileTypes: true });
  } catch {
    console.log('[mvffm] No saved movie metadata found. Run `crawl --source mvffm` first.');
    return;
  }

  const updates: CatalogItem[] = [];
  for (const d of entries.filter((e) => e.isDirectory()).slice(0, opts.limit)) {
    const movieDir = join(MOVIES_ROOT, d.name);
    const raw = await readJsonIfExists<unknown>(join(movieDir, 'meta.json'));
    const parsed = MovieMetaSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.m3u8Url) continue;

    const videoPath = join(movieDir, 'video.mp4');
    const status = await downloadHlsStream({
      m3u8Url: parsed.data.m3u8Url,
      outputPath: videoPath,
      headers: parsed.data.headers,
      source: 'mvffm',
    });
    if (status !== 'failed') {
      parsed.data.localPath = toDataRelPath(videoPath);
      await writeJsonAtomic(join(movieDir, 'meta.json'), parsed.data);
      updates.push(toMovieCatalogItem(parsed.data, movieDir));
    }
    console.log(`[mvffm] ${parsed.data.title}: hls=${status}`);
  }

  if (updates.length > 0) {
    await upsertCatalogItems(updates);
  }
}
