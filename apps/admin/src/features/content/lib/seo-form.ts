import {
  SEO_DELETED_ENTITY_KINDS,
  type SEO_DELETED_ENTITY_BEHAVIORS,
  SEO_STRUCTURED_DATA_KEYS,
  SEO_VERIFICATION_KEYS,
  SITEMAP_CONFIG_TYPE_VALUES,
  type SITEMAP_CHANGEFREQ_VALUES,
  type SeoSettings,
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
  sitemap: {
    enabled: boolean;
    max_urls: string;
    types: Record<SitemapType, { enabled: boolean; priority: string; changefreq: Changefreq | '' }>;
    custom_urls: string;
    exclude_paths: string;
  };
};

const defaultOf = (map: Record<string, Record<string, string>>, key: string) =>
  map[key]?.['default'] ?? '';

/** The form's values from the saved settings (the `default` locale of each map). */
export function valuesOf(settings: SeoSettings): SeoValues {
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
    sitemap: sitemapValuesOf(settings),
  };
}

/** The `default` level of the sitemap config; channel overrides stay as stored. */
function sitemapValuesOf(settings: SeoSettings): SeoValues['sitemap'] {
  const level = settings.sitemap_config.default ?? {};
  return {
    enabled: level.enabled ?? true,
    max_urls: level.max_urls_per_file === undefined ? '' : String(level.max_urls_per_file),
    types: Object.fromEntries(
      SITEMAP_CONFIG_TYPE_VALUES.map((type) => {
        const own = level.entity_types?.[type] ?? {};
        return [
          type,
          {
            enabled: own.enabled ?? true,
            priority: own.priority === undefined ? '' : String(own.priority),
            changefreq: own.changefreq ?? '',
          },
        ];
      }),
    ) as SeoValues['sitemap']['types'],
    custom_urls: (level.custom_urls ?? []).map((url) => url.path).join('\n'),
    exclude_paths: (level.exclude_paths ?? []).join('\n'),
  };
}

function sitemapPatchOf(values: SeoValues['sitemap'], settings: SeoSettings) {
  const level = settings.sitemap_config.default ?? {};
  const number = (value: string) => {
    const parsed = Number(value.replace(',', '.'));
    return value.trim() === '' || Number.isNaN(parsed) ? undefined : parsed;
  };
  // Custom URLs keep the priority and frequency stored for their path.
  const stored = new Map((level.custom_urls ?? []).map((url) => [url.path, url]));
  return {
    ...settings.sitemap_config,
    default: {
      ...level,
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
            },
          ];
        }),
      ),
      custom_urls: lines(values.custom_urls).map((path) => stored.get(path) ?? { path }),
      exclude_paths: lines(values.exclude_paths),
    },
  };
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
    robots_txt: withDefault(settings.robots_txt, values.robots),
    sitemap_config: sitemapPatchOf(values.sitemap, settings),
  };
}
