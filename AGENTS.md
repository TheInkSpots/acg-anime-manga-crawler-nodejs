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

#### Setup Commands

```bash
# 1. Install agent skills
npx skills add kalil0321/reverse-api-engineer
npx skills add vercel-labs/agent-browser

# 2. Install CLI dependencies (macOS / Homebrew example)
brew install agent-browser yt-dlp ffmpeg jq
agent-browser install

# 3. Node.js project dependencies
pnpm add crawlee playwright zod minisearch lz-string
pnpm add -D typescript tsx @types/node
npx playwright install chromium

```

---

### 2. Per-Target Extraction Strategy

1. **Manhuagui (Image Gallery + Client-Side Decoding)**
* **Rank & Chapter Lists:** Scrape `[https://m.manhuagui.com/rank/](https://m.manhuagui.com/rank/)` and `/comic/{id}/` via Playwright/Crawlee to collect title, rank, author, tags, and chapter URLs.
* **Page Images (`#p=1`, `#p=2`):** Avoid clicking through every page one by one. Use `agent-browser` or Playwright to inspect the chapter HTML/JS payload (typically compressed/obfuscated chapter metadata containing the full image filename array and CDN host), or intercept the image requests while passing the required `Referer` header when downloading.


2. **YouTube Anime Channels (`@MuseHK/videos`)**
* **Metadata First (No Browser Needed):** Use `yt-dlp --flat-playlist --dump-single-json` to pull the channel's video list and view counts into JSON, sort/filter by top views or playlist, then download with `--download-archive archive.txt` and `-f "bv*+ba/b" --merge-output-format mp4`.


3. **HLS Streaming Sites (`mvffm.net`)**
* **Catalog Crawl:** Crawl `/home/` to extract movie titles, slugs, genres, and detail page URLs.
* **Stream Extraction:** Open each movie page in Playwright, listen to `page.on('response')` for `.m3u8` master/variant playlists (checking nested `<iframe>` player embeds), capture the required `Referer` and `Origin` headers, and hand the `.m3u8` URL + headers off to `yt-dlp` or `ffmpeg` to download and remux.



---

### 3. Unified Searchable JSON Layout

Store one master index plus per-source/per-item JSON files so both `jq` and a search library can query across all three media types:

```text
data/
├── catalog.json                  # Unified searchable index (array of MediaItem)
├── manga/
│   └── manhuagui-19430/
│       ├── meta.json             # Title, rank, genres, chapter manifest
│       └── ch-219425/
│           ├── 001.webp
│           └── 002.webp
├── anime/
│   └── musehk/
│       ├── channel.json          # Channel metadata + ranked video list
│       ├── archive.txt           # yt-dlp deduplication log
│       └── videos/
└── movies/
    └── mvffm/
        ├── catalog.json
        └── resident-evil-2026/
            ├── meta.json         # Includes captured .m3u8 URL & headers
            └── video.mp4

```

---

### 4. Ready-to-Use `AGENTS.md`

Save this file at the root of your repository. It gives your coding agent clear rules, tool boundaries, schemas, and verification steps.

```markdown
# AGENTS.md — Media Crawling & Scraping Pipeline

## 1. Project Goal
Build a modular, resumable TypeScript scraping and media-archiving pipeline to learn image and video extraction across three source types:
1. **Manga (Image Galleries):** `https://m.manhuagui.com/rank/` -> comic detail -> chapter pages (`#p=1`, `#p=2`, ...).
2. **YouTube Anime Channels:** e.g., `https://www.youtube.com/@MuseHK/videos`.
3. **HLS Movie Streams (`.m3u8`):** `https://www.mvffm.net/home/` -> movie detail page -> embedded player `.m3u8` playlist.

All extracted metadata must be **strictly typed, validated with Zod, stored as structured JSON first**, and immediately searchable.

---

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

---

## 3. Repository Structure
```text
src/
├── schemas/
│   └── media.ts           # Zod schemas for Manga, Anime, Movie, and unified CatalogItem
├── crawlers/
│   ├── manhuagui.ts       # Rank list, comic metadata, chapter image manifest & downloader
│   ├── youtube.ts         # yt-dlp wrapper for channel metadata & top-ranked downloads
│   └── mvffm.ts           # Movie catalog crawler, .m3u8 interceptor, HLS downloader
├── utils/
│   ├── downloader.ts      # Rate-limited file/image fetcher with retry & header support
│   ├── hls.ts             # yt-dlp / ffmpeg subprocess wrapper for .m3u8 streams
│   └── storage.ts         # Atomic JSON writer & unified catalog.json indexer
├── search.ts              # CLI search utility using MiniSearch over data/catalog.json
└── cli.ts                 # Entrypoint: `crawl`, `download`, `index`, `search`
data/                      # Git-ignored output directory (JSON + media assets)

```

---

## 4. Data Schema Contract (JSON-First)

Every crawler MUST validate records with Zod before writing to disk. All items must normalize into `data/catalog.json` with this base shape:

```ts
export const CatalogItemSchema = z.object({
  id: z.string(), // e.g. "manhuagui:19430", "youtube:VIDEO_ID", "mvffm:resident-evil-2026"
  type: z.enum(['manga', 'anime', 'movie']),
  source: z.enum(['manhuagui', 'youtube', 'mvffm']),
  title: z.string(),
  altTitles: z.array(z.string()).default([]),
  rank: z.number().int().positive().optional(),
  tags: z.array(z.string()).default([]),
  sourceUrl: z.string().url(),
  localPath: z.string().optional(), // Relative path under data/
  scrapedAt: z.string().datetime(),
  extra: z.record(z.unknown()).default({}), // Chapters, viewCount, m3u8Url, etc.
});

```

---

## 5. Engineering Constraints & Guardrails

1. **Metadata Before Media:** Always support a `--metadata-only` flag (default during testing) so crawlers produce and validate JSON before downloading gigabytes of images or video.
2. **Limit Scope by Default:** Default `--limit 5` (top 5 ranked items) and `--max-chapters 1` during development runs. Never trigger unbounded full-site downloads without explicit CLI flags.
3. **Polite Concurrency:** Cap Crawlee `maxConcurrency` to `2`–`3` and add jittered delays between image/segment requests to avoid IP bans or HTTP 429s.
4. **Idempotency:** Check existing `meta.json` / `archive.txt` and existing files on disk before re-downloading.
5. **No Silent Failures:** Log failed Zod validations, expired `.m3u8` tokens, or HTTP 403/404 responses to `data/errors.ndjson` instead of crashing the entire run.

---

## 6. Verification Checklist (Run Before Completing Any Task)

1. Typecheck: `pnpm exec tsc --noEmit`
2. Smoke test metadata extraction:
* `pnpm start crawl --source manhuagui --limit 2 --metadata-only`
* `pnpm start crawl --source youtube --channel https://www.youtube.com/@MuseHK/videos --limit 5 --metadata-only`
* `pnpm start crawl --source mvffm --limit 2 --metadata-only`


3. Verify JSON validity & search:
* Confirm `data/catalog.json` parses cleanly and passes `CatalogItemSchema`.
* Run `pnpm start search "<keyword>"` and verify matching records are returned with source URLs and local paths.



```

<FollowUp label="Want me to generate the Zod schemas and the three starter crawler files (`manhuagui.ts`, `youtube.ts`, `mvffm.ts`) to match this AGENTS.md?" query="Generate the Zod schemas in src/schemas/media.ts and the starter TypeScript implementations for src/crawlers/manhuagui.ts, src/crawlers/youtube.ts, and src/crawlers/mvffm.ts matching the AGENTS.md structure."/>

```
