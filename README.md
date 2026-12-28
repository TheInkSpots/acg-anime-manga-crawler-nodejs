# goal
to learn crawling and scraping images and video.
download the top ranked anime and manga from these websites.
for the download data, i need it to be structural. can be search. stored as json first.

# websites
1. Manhuagui - Managa website
rank list: https://m.manhuagui.com/rank/
one of the manga context: https://m.manhuagui.com/comic/19430/
first chapter and first page: https://m.manhuagui.com/comic/19430/219425.html
2nd page of it: https://m.manhuagui.com/comic/19430/219425.html#p=2

2. Youtube channels that plays anime
example channel: https://www.youtube.com/@MuseHK/videos

3. movies streaming websites that uses HLS .m3u8 playlists
movies list: https://www.mvffm.net/home/
one of the movie page : https://www.mvffm.net/movies/resident-evil-2026/

# tools
using skills kalil0321/reverse-api-engineer
agent-browser
youtube downloader : yt-dlp
ffmpeg
playwright
Crawlee
Zod
### 1. Recommended Toolchain & Architecture

Each of your three targets represents a distinct scraping pattern: **obfuscated image galleries**, **structured video platforms**, and **HLS adaptive streams**. Splitting your toolchain into **Discovery** (agent-driven) and **Execution** (deterministic code) keeps token usage low and scrapers fast.

| Layer | Tool | Role in Pipeline |
| --- | --- | --- |
| **Interactive Discovery** | `agent-browser` (`vercel-labs/agent-browser`) | Native Rust browser CLI for AI agents (`open`, `snapshot -i`, `network`, `eval`) to inspect DOM trees, iframes, and live XHR/HLS requests without dumping raw HTML into context. |
| **API Reverse Engineering** | `kalil0321/reverse-api-engineer` | Agent skill that captures browser network traffic and generates typed API clients for internal JSON endpoints. |
| **Crawling & Orchestration** | **Crawlee** + **Playwright** (TypeScript) | Handles rank-list pagination, request queues, retries, headless browser network interception (`.m3u8` / image URLs), and concurrency. |
| **YouTube & HLS Downloading** | **`yt-dlp`** + **`ffmpeg`** | Downloads YouTube channel metadata/videos with incremental `--download-archive` tracking and remuxes HLS `.m3u8` streams directly into `.mp4`. |
| **Fast HLS Segment Fetcher** | **`N_m3u8DL-RE`** *(optional upgrade)* | Multi-threaded HLS/DASH downloader—significantly faster than plain `ffmpeg` for high-segment `.m3u8` movie streams. |
| **Validation & Storage** | **** + **JSON / NDJSON** | Enforces a unified searchable schema across manga, anime, and movies before writing to disk (`data/catalog.json` + per-title metadata). |
| **Search Layer (JSON-first)** | **MiniSearch** or **Fuse.js** (or `jq`) | Indexes your JSON files in memory for instant CLI/web full-text search without needing a database upfront. |


## 2. Core Toolchain & Operating Rules

### Discovery Phase (Agent-Driven)
- Use `agent-browser` for interactive page inspection. Before first use, run `agent-browser skills get core` and follow its workflow.
- Always follow the `open` -> `snapshot -i` -> interact -> re-`snapshot` loop. Never reuse stale `@eN` refs after navigation or DOM updates.
- Use the `kalil0321/reverse-api-engineer` skill whenever a site loads catalogs, chapters, or player configs via XHR/Fetch JSON endpoints. Prefer reverse-engineered HTTP/JSON requests over brittle DOM scraping.
- Always close `agent-browser` sessions (`agent-browser close`) when discovery finishes.

### Execution Phase (Deterministic Scripts)
- **Crawling & Browser Automation:** Use **Crawlee** (`PlaywrightCrawler` / `CheerioCrawler`) in TypeScript (`src/crawlers/`).
- **YouTube:** Never scrape YouTube with Playwright. Always use `yt-dlp` via child process (`execFile`) with:
  - `--flat-playlist --dump-single-json` for metadata discovery.
  - `--download-archive data/anime/archive.txt` for idempotency.
  - `-f "bv*+ba/b" --merge-output-format mp4` (requires `ffmpeg`).
- **HLS `.m3u8` Streams:** Use Playwright's `page.on('response')` (including child `iframe` requests) to intercept `.m3u8` URLs plus required `Referer` and `User-Agent` headers. Pass the captured manifest URL and headers to `yt-dlp` or `ffmpeg` for download/remuxing.
- **Image Downloads:** Download manga pages via HTTP client (`fetch`/`undici`) with concurrency limits and the exact `Referer` header captured during discovery. Do not screenshot pages.


Implemented the media crawling, indexing, and search pipeline matching [AGENTS.md](file:///Users/momo1971/acg_anime_manga_crawler_node/AGENTS.md), verified live against all three targets (`m.manhuagui.com`, `youtube.com/@MuseHK`, and `mvffm.net`).

### What was built
- **Schemas:** [src/schemas/media.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/schemas/media.ts) — Zod v4 schemas for `CatalogItem`, `MangaMeta`, `AnimeChannel`, and `MovieMeta`.
- **Storage & Downloaders:**
  - [src/utils/storage.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/utils/storage.ts) — Atomic JSON writes, `data/errors.ndjson` error log, `data/catalog.json` upsert & full `index` rebuild.
  - [src/utils/downloader.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/utils/downloader.ts) — Rate-limited, idempotent HTTP image fetcher with retries, jitter, and custom `Referer`/`User-Agent` headers.
  - [src/utils/hls.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/utils/hls.ts) — `yt-dlp` HLS `.m3u8` remuxer with `ffmpeg` fallback.
- **Crawlers:**
  - [src/crawlers/manhuagui.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/crawlers/manhuagui.ts) — Crawlee `PlaywrightCrawler` (`maxConcurrency: 2`) for rank list & comic details, plus `lz-string` unpacker for `SMH.reader(...)` so all signed chapter image URLs extract in one shot without page-by-page clicking.
  - [src/crawlers/youtube.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/crawlers/youtube.ts) — `yt-dlp` `execFile` wrapper (`--flat-playlist --dump-single-json`, sorted by `view_count`, `--download-archive` for idempotent MP4 downloads).
  - [src/crawlers/mvffm.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/crawlers/mvffm.ts) — Crawlee `PlaywrightCrawler` crawling `/home/` and intercepting `.m3u8` playlists + request headers across frames via `page.on('response')`.
- **Search, CLI & Self-Check:**
  - [src/search.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/search.ts) — `MiniSearch` over `data/catalog.json` with CJK substring fallback.
  - [src/cli.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/cli.ts) — `crawl`, `download`, `index`, `search` using Node's native `parseArgs` (defaults: `--limit 5`, `--max-chapters 1`).
  - [src/self-check.test.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/self-check.test.ts) — Unit tests for the Manhuagui LZString decoder, Zod validation, and Latin/CJK search.
- **Project setup:** [package.json](file:///Users/momo1971/acg_anime_manga_crawler_node/package.json), [tsconfig.json](file:///Users/momo1971/acg_anime_manga_crawler_node/tsconfig.json), [.gitignore](file:///Users/momo1971/acg_anime_manga_crawler_node/.gitignore); installed `yt-dlp`, `ffmpeg`, Node deps, and Playwright Chromium.

### Usage
```bash
pnpm start crawl --source manhuagui --limit 2 --metadata-only
pnpm start crawl --source youtube --channel https://www.youtube.com/@MuseHK/videos --limit 5 --metadata-only
pnpm start crawl --source mvffm --limit 2 --metadata-only
pnpm start download --source manhuagui --limit 1 --max-chapters 1
pnpm start index
pnpm start search "鬼灭"
```

### Verified
- `pnpm exec tsc --noEmit` — 0 errors.
- `pnpm test` — 2/2 passed.
- Live metadata smoke tests ran cleanly across all three sources (`data/catalog.json` indexed 9 validated items: 2 manga with decoded CDN page URLs, 5 YouTube videos ranked by views, 2 mvffm movies with live `.m3u8` URLs and headers) and `pnpm start search` returned hits for `"鬼灭"`, `"Muse"`, and `"鬼影"`.

### Skipped / Risks
- **Skipped:** Did not run full media downloads (`download` without `--metadata-only`) to avoid pulling multi-hundred-MB images/video during smoke testing, and did not install optional `N_m3u8DL-RE`.
- **Risks:** Manhuagui signed CDN query tokens (`e`, `m`) and mvffm `.m3u8` URLs can expire between `crawl --metadata-only` and a much later `download` run (re-run `crawl` without `--metadata-only` if tokens expire); YouTube view-count ranking scans the latest `max(limit * 5, 30)` videos (`shortcut:` noted in [youtube.ts](file:///Users/momo1971/acg_anime_manga_crawler_node/src/crawlers/youtube.ts)).
