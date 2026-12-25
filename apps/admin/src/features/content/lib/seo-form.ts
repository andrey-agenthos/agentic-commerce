import {
  SEO_DELETED_ENTITY_KINDS,
  type SEO_DELETED_ENTITY_BEHAVIORS,
  SEO_STRUCTURED_DATA_KEYS,
  SEO_VERIFICATION_KEYS,
  SITEMAP_CONFIG_TYPE_VALUES,
  type SITEMAP_CHANGEFREQ_VALUES,
  type SeoSettings,
  type SitemapConfigLevel,
} from '@commerce/contracts';

export const SEO_TABS = ['general', 'urls', 'titles', 'robots', 'sitemaps', 'structured'] as const;
export type SeoTab = (typeof SEO_TABS)[number];

export const PATTERN_KINDS = ['product', 'category', 'collection', 'brand'] as const;
export const TEMPLATE_KINDS = [
  'home',
  'product',
  'category',
  'collection',
  'brand',
  'page',
] as const;
export const ORG_TYPES = ['OnlineStore', 'Organization', 'Store', 'LocalBusiness'] as const;
export type SitemapType = (typeof SITEMAP_CONFIG_TYPE_VALUES)[number];
type Changefreq = (typeof SITEMAP_CHANGEFREQ_VALUES)[number];
const ROBOTS_DIRECTIVES = ['user-agent', 'allow', 'disallow', 'sitemap', 'crawl-delay'];

/** BR-F21-55: lines that are neither a known directive, a comment nor empty (warnings only). */
export function robotsWarnings(text: string): number[] {
  return text.split('\n').flatMap((raw, index) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) return [];
    const name = line.split(':')[0]?.trim().toLowerCase() ?? '';
    return line.includes(':') && ROBOTS_DIRECTIVES.includes(name) ? [] : [index + 1];
  });
}

const lines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');

export type TemplateKind = (typeof TEMPLATE_KINDS)[number];
export type SeoValues = {
  meta_description: string;
  og_image: string | null;
  twitter_site: string;
  facebook_app_id: string;
  verification: Record<(typeof SEO_VERIFICATION_KEYS)[number], string>;
  patterns: Record<(typeof PATTERN_KINDS)[number] | 'search', string>;
  locale_url_strategy: 'none' | 'path_prefix';
  prefix_default_locale: boolean;
  titles: Record<TemplateKind, string>;
  descriptions: Record<TemplateKind, string>;
  apply_template_to_custom_titles: boolean;
  structured: Record<(typeof SEO_STRUCTURED_DATA_KEYS)[number], boolean>;
  org: {
    type: (typeof ORG_TYPES)[number];
    name: string;
    legal_name: string;
    logo: string | null;
    url: string;
    same_as: string;
    vat_id: string;
    street: string;
    city: string;
    postal_code: string;
    country: string;
  };
  search_action: boolean;
  search_template: string;
  breadcrumbs_home: boolean;
  auto_redirect: boolean;
  deleted: Record<
    (typeof SEO_DELETED_ENTITY_KINDS)[number],
    (typeof SEO_DELETED_ENTITY_BEHAVIORS)[number]
  >;
  robots: string;
  sitemap: SitemapValues;
  /** What a channel sees, by its slug. An empty text or select: as in all channels. */
  channels: Record<string, { robots: string; sitemap: SitemapValues }>;
};
export type SitemapValues = {
  enabled: boolean;
  max_urls: string;
  types: Record<SitemapType, { enabled: boolean; priority: string; changefreq: Changefreq | '' }>;
  custom_urls: string;
  exclude_paths: string;
  exclude_out_of_stock: boolean;
  images: boolean;
  alternates: boolean;
  /** `all`, or the chosen page types separated by commas. */
  page_types: string;
};

export const ALL_PAGE_TYPES = 'all';
/** The chosen page types; null for all of them. */
export const pageTypesOf = (value: string): string[] | null =>
  value === ALL_PAGE_TYPES ? null : value.split(',').filter((id) => id !== '');

const defaultOf = (map: Record<string, Record<string, string>>, key: string) =>
  map[key]?.['default'] ?? '';

/** The form's values from the saved settings (the `default` locale of each map). */
export function valuesOf(settings: SeoSettings, channelSlugs: readonly string[] = []): SeoValues {
  const org = settings.organization;
  const record = <K extends string, V>(keys: readonly K[], value: (key: K) => V) =>
    Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, V>;
  return {
    meta_description: settings.default_meta_description['default'] ?? '',
    og_image: settings.default_og_image_asset_id,
    twitter_site: settings.twitter_site ?? '',
    facebook_app_id: settings.facebook_app_id ?? '',
    verification: record(SEO_VERIFICATION_KEYS, (key) => settings.verification_tags[key] ?? ''),
    patterns: record(
      [...PATTERN_KINDS, 'search'] as const,
      (key) => settings.url_patterns[key] ?? '',
    ),
    locale_url_strategy: settings.locale_url_strategy,
    prefix_default_locale: settings.prefix_default_locale,
    titles: record(TEMPLATE_KINDS, (key) => defaultOf(settings.title_templates, key)),
    descriptions: record(TEMPLATE_KINDS, (key) => defaultOf(settings.description_templates, key)),
    apply_template_to_custom_titles: settings.apply_template_to_custom_titles,
    structured: record(
      SEO_STRUCTURED_DATA_KEYS,
      (key) => settings.structured_data_enabled[key] !== false,
    ),
    org: {
      type: org.type ?? 'OnlineStore',
      name: org.name ?? '',
      legal_name: org.legal_name ?? '',
      logo: org.logo_asset_id ?? null,
      url: org.url ?? '',
      same_as: (org.same_as ?? []).join('\n'),
      vat_id: org.vat_id ?? '',
      street: org.address?.street_address_1 ?? '',
      city: org.address?.city ?? '',
      postal_code: org.address?.postal_code ?? '',
      country: org.address?.country ?? '',
    },
    search_action: settings.website_search_action.enabled,
    search_template: settings.website_search_action.target_template,
    breadcrumbs_home: settings.breadcrumbs.include_home,
    auto_redirect: settings.auto_redirect_on_slug_change,
    deleted: record(
      SEO_DELETED_ENTITY_KINDS,
      (key) => settings.deleted_entity_behavior[key] ?? 'gone',
    ),
    robots: settings.robots_txt['default'] ?? '',
    sitemap: sitemapValuesOf(settings.sitemap_config.default ?? {}),
    channels: record(channelSlugs, (slug) => ({
      robots: settings.robots_txt[slug] ?? '',
      sitemap: sitemapValuesOf(
        settings.sitemap_config.channels?.[slug] ?? {},
        settings.sitemap_config.default,
      ),
    })),
  };
}

/**
 * One level of the sitemap config. A channel's level is shown over the `inherited` one; its
 * numbers and frequencies stay empty when the channel has none of its own.
 */
function sitemapValuesOf(
  level: SitemapConfigLevel,
  inherited: SitemapConfigLevel = {},
): SitemapValues {
  return {
    enabled: level.enabled ?? inherited.enabled ?? true,
    max_urls: level.max_urls_per_file === undefined ? '' : String(level.max_urls_per_file),
    types: Object.fromEntries(
      SITEMAP_CONFIG_TYPE_VALUES.map((type) => {
        const own = level.entity_types?.[type] ?? {};
        return [
          type,
          {
            enabled: own.enabled ?? inherited.entity_types?.[type]?.enabled ?? true,
            priority: own.priority === undefined ? '' : String(own.priority),
            changefreq: own.changefreq ?? '',
          },
        ];
      }),
    ) as SitemapValues['types'],
    custom_urls: (level.custom_urls ?? inherited.custom_urls ?? [])
      .map((url) => url.path)
      .join('\n'),
    exclude_paths: (level.exclude_paths ?? inherited.exclude_paths ?? []).join('\n'),
    exclude_out_of_stock: level.exclude_out_of_stock ?? inherited.exclude_out_of_stock ?? false,
    images: level.include_images ?? inherited.include_images ?? true,
    alternates: level.include_alternates ?? inherited.include_alternates ?? true,
    page_types: (pageTypeIds(level) ?? pageTypeIds(inherited) ?? null)?.join(',') ?? ALL_PAGE_TYPES,
  };
}

/** Undefined when the level says nothing, null when it says every type. */
function pageTypeIds(level: SitemapConfigLevel): string[] | null | undefined {
  return level.entity_types?.page?.page_type_ids;
}

function sitemapLevelOf(values: SitemapValues, stored: SitemapConfigLevel) {
  const number = (value: string) => {
    const parsed = Number(value.replace(',', '.'));
    return value.trim() === '' || Number.isNaN(parsed) ? undefined : parsed;
  };
  // Custom URLs keep the priority and frequency stored for their path.
  const urls = new Map((stored.custom_urls ?? []).map((url) => [url.path, url]));
  return {
    ...stored,
    enabled: values.enabled,
    max_urls_per_file: number(values.max_urls),
    entity_types: Object.fromEntries(
      SITEMAP_CONFIG_TYPE_VALUES.map((type) => {
        const own = values.types[type];
        return [
          type,
          {
            enabled: own.enabled,
            priority: number(own.priority),
            changefreq: own.changefreq === '' ? undefined : own.changefreq,
            page_type_ids: type === 'page' ? pageTypesOf(values.page_types) : undefined,
          },
        ];
      }),
    ),
    custom_urls: lines(values.custom_urls).map((path) => urls.get(path) ?? { path }),
    exclude_paths: lines(values.exclude_paths),
    exclude_out_of_stock: values.exclude_out_of_stock,
    include_images: values.images,
    include_alternates: values.alternates,
  };
}

/** Without the keys that hold nothing; undefined when none is left. */
function compact<T extends object>(value: T): T | undefined {
  const kept = Object.entries(value).filter(([, held]) => held !== undefined);
  return kept.length === 0 ? undefined : (Object.fromEntries(kept) as T);
}

/**
 * Only what a channel sets differently is stored, so it keeps following the settings of all
 * channels in the rest: an untouched field stays as stored, one set back to the value of all
 * channels is dropped.
 */
function channelLevelOf(
  values: SitemapValues,
  shared: SitemapValues,
  settings: SeoSettings,
  slug: string,
): SitemapConfigLevel | undefined {
  const inherited = settings.sitemap_config.default ?? {};
  const stored = settings.sitemap_config.channels?.[slug] ?? {};
  const before = sitemapValuesOf(stored, inherited);
  const next = sitemapLevelOf(values, {
    custom_urls: stored.custom_urls ?? inherited.custom_urls,
  });
  const own = <V, S>(now: V, old: V, all: V, held: S, changed: S) =>
    now === old ? held : now === all ? undefined : changed;
  return compact({
    ...stored,
    enabled: own(values.enabled, before.enabled, shared.enabled, stored.enabled, next.enabled),
    max_urls_per_file: next.max_urls_per_file,
    entity_types: compact(
      Object.fromEntries(
        SITEMAP_CONFIG_TYPE_VALUES.map((type) => [
          type,
          compact({
            ...next.entity_types[type],
            enabled: own(
              values.types[type].enabled,
              before.types[type].enabled,
              shared.types[type].enabled,
              stored.entity_types?.[type]?.enabled,
              values.types[type].enabled,
            ),
            page_type_ids:
              type === 'page'
                ? own(
                    values.page_types,
                    before.page_types,
                    shared.page_types,
                    pageTypeIds(stored),
                    pageTypesOf(values.page_types),
                  )
                : undefined,
          }),
        ]),
      ),
    ),
    custom_urls: own(
      values.custom_urls,
      before.custom_urls,
      shared.custom_urls,
      stored.custom_urls,
      next.custom_urls,
    ),
    exclude_paths: own(
      values.exclude_paths,
      before.exclude_paths,
      shared.exclude_paths,
      stored.exclude_paths,
      next.exclude_paths,
    ),
    exclude_out_of_stock: own(
      values.exclude_out_of_stock,
      before.exclude_out_of_stock,
      shared.exclude_out_of_stock,
      stored.exclude_out_of_stock,
      values.exclude_out_of_stock,
    ),
    include_images: own(
      values.images,
      before.images,
      shared.images,
      stored.include_images,
      values.images,
    ),
    include_alternates: own(
      values.alternates,
      before.alternates,
      shared.alternates,
      stored.include_alternates,
      values.alternates,
    ),
  });
}

function sitemapPatchOf(values: SeoValues, settings: SeoSettings) {
  const config = settings.sitemap_config;
  // Settings of channels that are not in the form stay as stored.
  const channels: Record<string, SitemapConfigLevel> = Object.fromEntries([
    ...Object.entries(config.channels ?? {}).filter(([slug]) => !(slug in values.channels)),
    ...Object.entries(values.channels).flatMap(([slug, own]) => {
      const level = channelLevelOf(own.sitemap, values.sitemap, settings, slug);
      return level === undefined ? [] : [[slug, level] as const];
    }),
  ]);
  return {
    default: sitemapLevelOf(values.sitemap, config.default ?? {}),
    ...(Object.keys(channels).length === 0 ? {} : { channels }),
  };
}

function robotsPatchOf(values: SeoValues, settings: SeoSettings): Record<string, string> {
  const texts = {
    ...settings.robots_txt,
    default: values.robots,
    ...Object.fromEntries(Object.entries(values.channels).map(([slug, own]) => [slug, own.robots])),
  };
  return Object.fromEntries(
    Object.entries(texts).flatMap(([key, value]) => {
      const kept = text(value);
      return kept === undefined ? [] : [[key, kept]];
    }),
  );
}

const text = (value: string) => {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
};
/** Keeps the other locales of a map and sets (or clears) its `default`. */
function withDefault(map: Record<string, string>, value: string): Record<string, string> {
  const rest = Object.fromEntries(Object.entries(map).filter(([key]) => key !== 'default'));
  const next = text(value);
  return next === undefined ? rest : { ...rest, default: next };
}

/** The update input from the form; locale variants stored through the API are kept. */
export function patchOf(values: SeoValues, settings: SeoSettings) {
  const templates = (
    map: Record<string, Record<string, string>>,
    form: Record<TemplateKind, string>,
  ) =>
    Object.fromEntries(TEMPLATE_KINDS.map((key) => [key, withDefault(map[key] ?? {}, form[key])]));
  const address = {
    street_address_1: text(values.org.street),
    city: text(values.org.city),
    postal_code: text(values.org.postal_code),
    country: text(values.org.country)?.toUpperCase(),
  };
  const hasAddress = Object.values(address).some((value) => value !== undefined);
  const organization = Object.fromEntries(
    Object.entries({
      ...settings.organization,
      type: values.org.type,
      name: text(values.org.name),
      legal_name: text(values.org.legal_name),
      logo_asset_id: values.org.logo,
      url: text(values.org.url),
      same_as: values.org.same_as
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== ''),
      vat_id: text(values.org.vat_id),
      address: hasAddress
        ? Object.fromEntries(Object.entries(address).filter(([, value]) => value !== undefined))
        : undefined,
    }).filter(([, value]) => value !== undefined && value !== null),
  );
  return {
    expected_version: settings.version,
    default_meta_description: withDefault(
      settings.default_meta_description,
      values.meta_description,
    ),
    default_og_image_asset_id: values.og_image,
    twitter_site: text(values.twitter_site) ?? null,
    facebook_app_id: text(values.facebook_app_id) ?? null,
    verification_tags: Object.fromEntries(
      Object.entries(values.verification).flatMap(([key, value]) =>
        text(value) === undefined ? [] : [[key, value.trim()]],
      ),
    ),
    url_patterns: Object.fromEntries(
      Object.entries(values.patterns).flatMap(([key, value]) =>
        text(value) === undefined ? [] : [[key, value.trim()]],
      ),
    ),
    locale_url_strategy: values.locale_url_strategy,
    prefix_default_locale: values.prefix_default_locale,
    title_templates: templates(settings.title_templates, values.titles),
    description_templates: templates(settings.description_templates, values.descriptions),
    apply_template_to_custom_titles: values.apply_template_to_custom_titles,
    structured_data_enabled: values.structured,
    organization,
    website_search_action: {
      enabled: values.search_action,
      target_template: values.search_template,
    },
    breadcrumbs: { ...settings.breadcrumbs, include_home: values.breadcrumbs_home },
    auto_redirect_on_slug_change: values.auto_redirect,
    deleted_entity_behavior: values.deleted,
    robots_txt: robotsPatchOf(values, settings),
    sitemap_config: sitemapPatchOf(values, settings),
  };
}
