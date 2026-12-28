import { parseArgs } from 'node:util';
import { crawlManhuagui, downloadManhuaguiSaved } from './crawlers/manhuagui.js';
import {
  crawlYoutube,
  DEFAULT_YOUTUBE_CHANNEL,
  downloadYoutubeSaved,
} from './crawlers/youtube.js';
import { crawlMvffm, downloadMvffmSaved } from './crawlers/mvffm.js';
import { searchCatalog } from './search.js';
import { rebuildCatalogIndex } from './utils/storage.js';

function printUsage(): void {
  console.log(`Usage:
  pnpm start crawl    --source <manhuagui|youtube|mvffm|all> [--limit 5] [--max-chapters 1] [--channel <url>] [--metadata-only]
  pnpm start download --source <manhuagui|youtube|mvffm|all> [--limit 5] [--max-chapters 1] [--channel <url>]
  pnpm start index
  pnpm start search   <keyword> [--type <manga|anime|movie>] [--source <manhuagui|youtube|mvffm>]`);
}

function parsePositiveInt(val: string | undefined, fallback: number): number {
  if (!val) return fallback;
  const n = Number(val);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Expected positive integer, got: ${val}`);
  }
  return n;
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help') {
    printUsage();
    return;
  }

  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      source: { type: 'string', default: 'all' },
      limit: { type: 'string' },
      'max-chapters': { type: 'string' },
      'metadata-only': { type: 'boolean', default: false },
      channel: { type: 'string', default: DEFAULT_YOUTUBE_CHANNEL },
      type: { type: 'string' },
    },
  });

  const limit = parsePositiveInt(values.limit, 5);
  const maxChapters = parsePositiveInt(values['max-chapters'], 1);
  const source = values.source;
  const channelUrl = values.channel;

  if (command === 'crawl') {
    const metadataOnly = values['metadata-only'];
    if (source === 'manhuagui' || source === 'all') {
      await crawlManhuagui({ limit, maxChapters, metadataOnly });
    }
    if (source === 'youtube' || source === 'all') {
      await crawlYoutube({ channelUrl, limit, metadataOnly });
    }
    if (source === 'mvffm' || source === 'all') {
      await crawlMvffm({ limit, metadataOnly });
    }
    if (!['manhuagui', 'youtube', 'mvffm', 'all'].includes(source)) {
      throw new Error(`Unknown source: ${source}`);
    }
    return;
  }

  if (command === 'download') {
    if (source === 'manhuagui' || source === 'all') {
      await downloadManhuaguiSaved({ limit, maxChapters });
    }
    if (source === 'youtube' || source === 'all') {
      await downloadYoutubeSaved({ channelUrl, limit });
    }
    if (source === 'mvffm' || source === 'all') {
      await downloadMvffmSaved({ limit });
    }
    if (!['manhuagui', 'youtube', 'mvffm', 'all'].includes(source)) {
      throw new Error(`Unknown source: ${source}`);
    }
    return;
  }

  if (command === 'index') {
    const items = await rebuildCatalogIndex();
    console.log(`[index] Rebuilt data/catalog.json with ${items.length} item(s)`);
    return;
  }

  if (command === 'search') {
    const keyword = positionals.join(' ').trim();
    const hits = await searchCatalog(keyword, {
      type: values.type,
      source: source === 'all' ? undefined : source,
    });
    if (hits.length === 0) {
      console.log(`No matches found for "${keyword}".`);
      return;
    }
    for (const { item } of hits) {
      const rankLabel = item.rank ? `#${item.rank}` : '-';
      console.log(
        `[${item.type}/${item.source}] ${rankLabel} ${item.title}\n  url: ${item.sourceUrl}\n  local: ${item.localPath ?? '(none)'}`,
      );
    }
    return;
  }

  printUsage();
  process.exitCode = 1;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
