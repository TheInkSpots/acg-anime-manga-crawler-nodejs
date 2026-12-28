import MiniSearch from 'minisearch';
import type { CatalogItem } from './schemas/media.js';
import { CATALOG_PATH, readCatalog } from './utils/storage.js';

export interface SearchHit {
  item: CatalogItem;
  score: number;
}

export function searchItems(
  items: CatalogItem[],
  query: string,
  filter?: { type?: string; source?: string },
): SearchHit[] {
  const filtered = items.filter((item) => {
    if (filter?.type && item.type !== filter.type) return false;
    if (filter?.source && item.source !== filter.source) return false;
    return true;
  });

  const q = query.trim();
  if (!q) return filtered.map((item) => ({ item, score: 1 }));

  const mini = new MiniSearch<CatalogItem>({
    fields: ['title', 'altTitlesText', 'tagsText', 'source', 'type', 'id'],
    storeFields: ['id'],
    extractField: (doc, fieldName) => {
      if (fieldName === 'altTitlesText') return doc.altTitles.join(' ');
      if (fieldName === 'tagsText') return doc.tags.join(' ');
      return String(doc[fieldName as keyof CatalogItem] ?? '');
    },
    tokenize: (text) =>
      text
        .toLowerCase()
        .split(/[\s,，、：:·\-_/|()[\]【】]+/)
        .filter(Boolean),
  });
  mini.addAll(filtered);

  const byId = new Map(filtered.map((item) => [item.id, item]));
  const hits = new Map<string, SearchHit>();

  for (const res of mini.search(q, { prefix: true, fuzzy: 0.2 })) {
    const item = byId.get(String(res.id));
    if (item) hits.set(item.id, { item, score: res.score });
  }

  // Substring fallback handles CJK partial queries (e.g. "鬼灭" matching "鬼灭之刃")
  const needle = q.toLowerCase();
  for (const item of filtered) {
    if (hits.has(item.id)) continue;
    const haystack = [item.title, ...item.altTitles, ...item.tags, item.id].join(' ').toLowerCase();
    if (haystack.includes(needle)) {
      hits.set(item.id, { item, score: 0.5 });
    }
  }

  return Array.from(hits.values()).sort((a, b) => b.score - a.score);
}

export async function searchCatalog(
  query: string,
  opts: { type?: string; source?: string; catalogPath?: string } = {},
): Promise<SearchHit[]> {
  const items = await readCatalog(opts.catalogPath ?? CATALOG_PATH);
  return searchItems(items, query, opts);
}
