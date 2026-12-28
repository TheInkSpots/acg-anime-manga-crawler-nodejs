import { z } from 'zod';

export const MediaTypeSchema = z.enum(['manga', 'anime', 'movie']);
export const SourceSchema = z.enum(['manhuagui', 'youtube', 'mvffm']);

export const CatalogItemSchema = z.object({
  id: z.string().min(1),
  type: MediaTypeSchema,
  source: SourceSchema,
  title: z.string().min(1),
  altTitles: z.array(z.string()).default([]),
  rank: z.number().int().positive().optional(),
  tags: z.array(z.string()).default([]),
  sourceUrl: z.url(),
  localPath: z.string().optional(),
  scrapedAt: z.iso.datetime(),
  extra: z.record(z.string(), z.unknown()).default({}),
});

export type CatalogItem = z.infer<typeof CatalogItemSchema>;

export const MangaChapterSchema = z.object({
  chapterId: z.string().min(1),
  title: z.string().min(1),
  url: z.url(),
  pageCount: z.number().int().nonnegative().optional(),
  images: z.array(z.url()).default([]),
  referer: z.url().optional(),
  localDir: z.string().optional(),
});

export const MangaMetaSchema = z.object({
  id: z.string().min(1),
  comicId: z.string().min(1),
  title: z.string().min(1),
  altTitles: z.array(z.string()).default([]),
  rank: z.number().int().positive().optional(),
  authors: z.array(z.string()).default([]),
  tags: z.array(z.string()).default([]),
  status: z.string().optional(),
  coverUrl: z.url().optional(),
  sourceUrl: z.url(),
  chapters: z.array(MangaChapterSchema).default([]),
  scrapedAt: z.iso.datetime(),
});

export type MangaMeta = z.infer<typeof MangaMetaSchema>;

export const AnimeVideoSchema = z.object({
  id: z.string().min(1),
  videoId: z.string().min(1),
  title: z.string().min(1),
  rank: z.number().int().positive().optional(),
  viewCount: z.number().int().nonnegative().optional(),
  duration: z.number().nonnegative().optional(),
  uploadDate: z.string().optional(),
  sourceUrl: z.url(),
  localPath: z.string().optional(),
  scrapedAt: z.iso.datetime(),
});

export const AnimeChannelSchema = z.object({
  channelSlug: z.string().min(1),
  channelTitle: z.string().min(1),
  channelUrl: z.url(),
  scrapedAt: z.iso.datetime(),
  videos: z.array(AnimeVideoSchema),
});

export type AnimeChannel = z.infer<typeof AnimeChannelSchema>;

export const MovieMetaSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  title: z.string().min(1),
  altTitles: z.array(z.string()).default([]),
  rank: z.number().int().positive().optional(),
  tags: z.array(z.string()).default([]),
  posterUrl: z.url().optional(),
  sourceUrl: z.url(),
  m3u8Url: z.url().optional(),
  m3u8Urls: z.array(z.url()).default([]),
  headers: z.record(z.string(), z.string()).default({}),
  localPath: z.string().optional(),
  scrapedAt: z.iso.datetime(),
});

export type MovieMeta = z.infer<typeof MovieMetaSchema>;

export const CatalogFileSchema = z.array(CatalogItemSchema);
