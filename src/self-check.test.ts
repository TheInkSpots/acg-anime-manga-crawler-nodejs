import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import LZString from 'lz-string';
import {
  buildChapterImageUrls,
  decodeManhuaguiChapterHtml,
} from './crawlers/manhuagui.js';
import { CatalogItemSchema } from './schemas/media.js';
import { searchItems } from './search.js';

describe('manhuagui chapter decoder', () => {
  it('unpacks LZString-compressed SMH.reader payload and builds signed image URLs', () => {
    const dict = [
      'SMH',
      'reader',
      'bookId',
      '19430',
      'chapterId',
      '219425',
      'chapterName',
      '第01回',
      'images',
      '/ps4/g/test/001.jpg.webp',
      'sl',
      'e',
      '123456',
      'm',
      'tokenABC',
    ];
    const compressed = LZString.compressToBase64(dict.join('|'));
    const html = `<script>window["\\x65\\x76\\x61\\x6c"](function(p,a,c,k,e,d){return p}('0.1({"2":3,"4":5,"6":"7","8":["9"],"a":{"b":c,"d":"e"}})',62,${dict.length},'${compressed}'['\\x73\\x70\\x6c\\x69\\x63']('\\x7c'),0,{}))</script>`;

    const decoded = decodeManhuaguiChapterHtml(html);
    assert.ok(decoded);
    assert.equal(decoded.bookId, 19430);
    assert.equal(decoded.chapterId, 219425);
    assert.deepEqual(decoded.images, ['/ps4/g/test/001.jpg.webp']);

    const urls = buildChapterImageUrls(decoded, 'eu2.hamreus.com');
    assert.deepEqual(urls, ['https://eu2.hamreus.com/ps4/g/test/001.jpg.webp?e=123456&m=tokenABC']);
  });
});

describe('catalog schema and search', () => {
  it('validates items and finds both Latin and CJK partial matches', () => {
    const now = new Date().toISOString();
    const items = [
      CatalogItemSchema.parse({
        id: 'manhuagui:19430',
        type: 'manga',
        source: 'manhuagui',
        title: '鬼灭之刃',
        rank: 1,
        tags: ['冒险', '热血'],
        sourceUrl: 'https://m.manhuagui.com/comic/19430/',
        localPath: 'manga/manhuagui-19430',
        scrapedAt: now,
      }),
      CatalogItemSchema.parse({
        id: 'mvffm:resident-evil-2026',
        type: 'movie',
        source: 'mvffm',
        title: '惡靈古堡：爆發夜',
        altTitles: ['Resident Evil'],
        rank: 1,
        tags: ['動作片', '科幻片'],
        sourceUrl: 'https://www.mvffm.net/movies/resident-evil-2026/',
        localPath: 'movies/mvffm/resident-evil-2026',
        scrapedAt: now,
      }),
    ];

    assert.equal(searchItems(items, '鬼灭').length, 1);
    assert.equal(searchItems(items, 'resident').length, 1);
    assert.equal(searchItems(items, '惡靈', { type: 'movie' })[0]?.item.id, 'mvffm:resident-evil-2026');
  });
});
