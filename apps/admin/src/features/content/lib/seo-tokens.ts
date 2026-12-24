import type { MessageDescriptor } from '../../../shared/i18n';
import type { TemplateToken } from '../../../shared/inputs';
import { contentMessages } from './messages';
import type { PATTERN_KINDS, TemplateKind } from './seo-form';

const m = contentMessages.seo.tokens;

/** Every placeholder of SEO templates (F21 §5.8): its name, and a value for the example. */
const TOKENS = {
  '{slug}': [m.slug, m.slugExample],
  '{path}': [m.path, m.pathExample],
  '{id}': [m.id, m.idExample],
  '{query}': [m.query, m.queryExample],
  '{search_term_string}': [m.query, m.queryExample],
  '{store_name}': [m.storeName, m.storeNameExample],
  '{channel_name}': [m.channelName, m.channelNameExample],
  '{name}': [m.name, m.nameExample],
  '{title}': [m.title, m.titleExample],
  '{brand}': [m.brand, m.brandExample],
  '{category}': [m.category, m.categoryExample],
  '{parent}': [m.parent, m.parentExample],
  '{price}': [m.price, m.priceExample],
  '{sku}': [m.sku, m.skuExample],
  '{page_type}': [m.pageType, m.pageTypeExample],
  '{sitemap_index_url}': [m.sitemapUrl, m.sitemapUrlExample],
  '{storefront_url}': [m.storefrontUrl, m.storefrontUrlExample],
} as const satisfies Record<string, readonly [MessageDescriptor, MessageDescriptor]>;
export type SeoToken = keyof typeof TOKENS;

export const PATTERN_TOKENS: Record<(typeof PATTERN_KINDS)[number], readonly SeoToken[]> = {
  product: ['{slug}', '{id}'],
  category: ['{slug}', '{path}', '{id}'],
  collection: ['{slug}', '{id}'],
  brand: ['{slug}', '{id}'],
};
export const TEMPLATE_TOKENS: Record<TemplateKind, readonly SeoToken[]> = {
  home: ['{store_name}', '{channel_name}'],
  product: ['{name}', '{brand}', '{category}', '{price}', '{sku}', '{store_name}'],
  category: ['{name}', '{parent}', '{store_name}'],
  collection: ['{name}', '{store_name}'],
  brand: ['{name}', '{store_name}'],
  page: ['{title}', '{page_type}', '{parent}', '{store_name}'],
};
export const ROBOTS_TOKENS: readonly SeoToken[] = ['{sitemap_index_url}', '{storefront_url}'];
export const SEARCH_TOKENS: readonly SeoToken[] = ['{storefront_url}', '{search_term_string}'];

type T = (message: MessageDescriptor, values?: Record<string, string>) => string;

export function tokensOf(tokens: readonly SeoToken[], t: T): TemplateToken[] {
  return tokens.map((token) => ({
    token,
    label: t(TOKENS[token][0]),
    description: t(m.example, { value: t(TOKENS[token][1]) }),
  }));
}

/** The template with every known placeholder replaced by its example value. */
export function exampleOf(template: string, t: T): string {
  return template.replace(/\{[a-z_]+\}/g, (token) =>
    token in TOKENS ? t(TOKENS[token as SeoToken][1]) : token,
  );
}
