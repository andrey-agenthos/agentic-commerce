// F21 §9.6 sitemaps and robots (slice F21.9, MVP part). Handlers: apps/api/src/content. Settings
// (`seo_settings.sitemap_config`, robots text) come with F21.4; until then the §8.6.1 defaults
// and the §8.7 default robots template apply. Hosted XML is rendered by the storefront from
// `storefront_sitemap.entries` (US-F21-32).
import { z } from 'zod';
import { registry } from './registry.js';

export const SITEMAP_TYPE_VALUES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'custom',
] as const;

const Channel = z.string().min(1).max(100).optional();
const Locale = z.string().min(2).max(35).optional();
const STOREFRONT = { permissions: [] as const, mcp: { exclude: true } };

export const SitemapFileSchema = z.object({
  type: z.enum(SITEMAP_TYPE_VALUES),
  locale: z.string(),
  page: z.number().int(),
  /** Root-relative path the storefront serves the file at. */
  path: z.string(),
  count: z.number().int(),
  lastmod: z.iso.datetime().nullable(),
});

export const SitemapEntrySchema = z.object({
  /** Absolute URL when the channel has a storefront base URL, else the path. */
  loc: z.string(),
  path: z.string(),
  lastmod: z.iso.datetime().nullable(),
  changefreq: z.string(),
  priority: z.number(),
});

export const storefrontSitemapIndex = registry.define({
  name: 'storefront_sitemap.index',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the sitemap index',
  summary:
    'The sitemap files of the channel per entity type and locale (§8.6.2), at most 10 000 URLs each. Empty outside production environments (BR-F21-50).',
  input: z.object({ channel: Channel, locale: Locale }),
  output: z.object({ files: z.array(SitemapFileSchema) }),
  http: { method: 'GET', path: '/sitemap' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontSitemapEntries = registry.define({
  name: 'storefront_sitemap.entries',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get the entries of a sitemap file',
  summary:
    'The URLs of one sitemap file (§8.6.3): visible entities of the type in the channel, ordered by id so files keep their content.',
  input: z.object({
    channel: Channel,
    locale: Locale,
    type: z.enum(SITEMAP_TYPE_VALUES),
    page: z.coerce.number().int().min(1).max(50_000).default(1),
  }),
  output: z.object({ entries: z.array(SitemapEntrySchema) }),
  http: { method: 'GET', path: '/sitemap/entries' },
  channelScoped: true,
  ...STOREFRONT,
});

export const storefrontRobotsTxt = registry.define({
  name: 'storefront_seo.robots_txt',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get robots.txt',
  summary:
    'The robots.txt text of the channel (§8.7) with its Sitemap line; `Disallow: /` outside production environments (BR-F21-50).',
  input: z.object({ channel: Channel }),
  output: z.object({ text: z.string() }),
  http: { method: 'GET', path: '/robots' },
  channelScoped: true,
  ...STOREFRONT,
});
