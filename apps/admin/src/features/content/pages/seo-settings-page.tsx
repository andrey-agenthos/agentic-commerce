import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  SEO_STRUCTURED_DATA_KEYS,
  SEO_VERIFICATION_KEYS,
  SITEMAP_CHANGEFREQ_VALUES,
  SITEMAP_CONFIG_TYPE_VALUES,
  seoSettingsUpdate,
  type SeoSettings,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { ImageField } from '../../../shared/inputs';
import {
  Button,
  ConfirmDialog,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
} from '../../../shared/ui';
import { seoSettingsQuery } from '../api/queries';
import { contentMessages } from '../lib/messages';

const m = contentMessages.seo;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/seo');

export const SEO_TABS = ['general', 'urls', 'titles', 'robots', 'sitemaps', 'structured'] as const;
export type SeoTab = (typeof SEO_TABS)[number];

const PATTERN_KINDS = ['product', 'category', 'collection', 'brand'] as const;
const PATTERN_VARIABLES: Record<(typeof PATTERN_KINDS)[number], string> = {
  product: '{slug}, {id}',
  category: '{slug}, {path}, {id}',
  collection: '{slug}, {id}',
  brand: '{slug}, {id}',
};
const TEMPLATE_KINDS = ['home', 'product', 'category', 'collection', 'brand', 'page'] as const;
const TEMPLATE_VARIABLES: Record<(typeof TEMPLATE_KINDS)[number], string> = {
  home: '{store_name}, {channel_name}',
  product: '{name}, {brand}, {category}, {price}, {sku}, {store_name}',
  category: '{name}, {parent}, {store_name}',
  collection: '{name}, {store_name}',
  brand: '{name}, {store_name}',
  page: '{title}, {page_type}, {parent}, {store_name}',
};
const ORG_TYPES = ['OnlineStore', 'Organization', 'Store', 'LocalBusiness'] as const;
type SitemapType = (typeof SITEMAP_CONFIG_TYPE_VALUES)[number];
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

type Kind = (typeof TEMPLATE_KINDS)[number];
type Values = {
  meta_description: string;
  og_image: string | null;
  twitter_site: string;
  facebook_app_id: string;
  verification: Record<(typeof SEO_VERIFICATION_KEYS)[number], string>;
  patterns: Record<(typeof PATTERN_KINDS)[number] | 'search', string>;
  locale_url_strategy: 'none' | 'path_prefix';
  prefix_default_locale: boolean;
  titles: Record<Kind, string>;
  descriptions: Record<Kind, string>;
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
export function valuesOf(settings: SeoSettings): Values {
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
    robots: settings.robots_txt['default'] ?? '',
    sitemap: sitemapValuesOf(settings),
  };
}

/** The `default` level of the sitemap config; channel overrides stay as stored. */
function sitemapValuesOf(settings: SeoSettings): Values['sitemap'] {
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
    ) as Values['sitemap']['types'],
    custom_urls: (level.custom_urls ?? []).map((url) => url.path).join('\n'),
    exclude_paths: (level.exclude_paths ?? []).join('\n'),
  };
}

function sitemapPatchOf(values: Values['sitemap'], settings: SeoSettings) {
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
export function patchOf(values: Values, settings: SeoSettings) {
  const templates = (map: Record<string, Record<string, string>>, form: Record<Kind, string>) =>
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
    robots_txt: withDefault(settings.robots_txt, values.robots),
    sitemap_config: sitemapPatchOf(values.sitemap, settings),
  };
}

/** Settings › SEO (F21 §12.8, tabs General, URL structure, Titles & descriptions, Structured data). */
export function SeoSettingsPage() {
  const t = useT();
  const router = useRouter();
  const navigate = route.useNavigate();
  const { tab } = route.useSearch();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(seoSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'seo:write');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmTypes, setConfirmTypes] = useState<string[] | null>(null);
  const { register, handleSubmit, control, reset } = useForm<Values>({
    defaultValues: valuesOf(settings),
  });
  const metaDescription = useWatch({ control, name: 'meta_description' });
  const robots = useWatch({ control, name: 'robots' });
  const robotsIssues = robotsWarnings(robots);

  const save = async (values: Values, confirm: boolean) => {
    setMessage(null);
    try {
      const saved = await callOperation(client, seoSettingsUpdate, {
        ...patchOf(values, settings),
        ...(confirm ? { confirm_url_change: true } : {}),
      });
      queryClient.setQueryData(seoSettingsQuery(api, environmentId).queryKey, saved);
      reset(valuesOf(saved));
      setMessage({ ok: true, text: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'CONFIRMATION_REQUIRED') {
        const changed = (first.details?.['changed_patterns'] as string[] | undefined) ?? [];
        setConfirmTypes(changed);
        return;
      }
      setMessage({
        ok: false,
        text:
          first?.code === 'CONFLICT'
            ? t(m.conflict)
            : first
              ? `${first.field ? `${first.field}: ` : ''}${first.message}`
              : t(m.failed),
      });
    }
  };
  const submit = handleSubmit((values) => save(values, false));

  return (
    <>
      <PageHeader title={t(m.title)}>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            void navigate({ search: { tab: next as SeoTab } });
          }}
        >
          <TabsList>
            {SEO_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(m.tabs[key])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <form
        className="flex max-w-3xl flex-col gap-6 p-6"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="text-muted-fg text-sm">{t(m.description)}</p>
        <fieldset
          disabled={!canWrite}
          // The titles tab brings a card per page type; the others are one card.
          className={
            tab === 'titles' ? 'flex flex-col gap-4' : 'surface-card flex flex-col gap-5 p-5'
          }
        >
          {tab === 'general' ? (
            <>
              {dashboard.environment.banner === null ? null : (
                <p className="bg-subtle rounded-md px-3 py-2 text-sm">
                  {t(m.general.nonProduction)}
                </p>
              )}
              <Field
                id="seo-meta-description"
                label={t(m.general.metaDescription)}
                hint={t(m.general.metaDescriptionHint, { count: metaDescription.length })}
              >
                <Textarea
                  id="seo-meta-description"
                  rows={3}
                  maxLength={300}
                  {...register('meta_description')}
                />
              </Field>
              <Controller
                control={control}
                name="og_image"
                render={({ field }) => (
                  <ImageField
                    label={t(m.general.ogImage)}
                    client={client}
                    value={field.value}
                    onChange={field.onChange}
                    disabled={!canWrite}
                    minWidth={600}
                    minHeight={315}
                  />
                )}
              />
              <div className="grid gap-4 md:grid-cols-2">
                <Field id="seo-twitter" label={t(m.general.twitter)}>
                  <Input id="seo-twitter" placeholder="@" {...register('twitter_site')} />
                </Field>
                <Field id="seo-facebook" label={t(m.general.facebookAppId)}>
                  <Input id="seo-facebook" inputMode="numeric" {...register('facebook_app_id')} />
                </Field>
              </div>
              <h2 className="text-sm font-semibold">{t(m.general.verification)}</h2>
              <div className="grid gap-4 md:grid-cols-2">
                {SEO_VERIFICATION_KEYS.map((key) => (
                  <Field
                    key={key}
                    id={`seo-verification-${key}`}
                    label={t(m.general.verificationKeys[key])}
                  >
                    <Input id={`seo-verification-${key}`} {...register(`verification.${key}`)} />
                  </Field>
                ))}
              </div>
            </>
          ) : null}

          {tab === 'urls' ? (
            <>
              <h2 className="text-sm font-semibold">{t(m.urls.patterns)}</h2>
              {PATTERN_KINDS.map((kind) => (
                <Field
                  key={kind}
                  id={`seo-pattern-${kind}`}
                  label={t(m.urls.types[kind])}
                  hint={t(m.urls.patternsHint, { variables: PATTERN_VARIABLES[kind] })}
                >
                  <Input
                    id={`seo-pattern-${kind}`}
                    className="font-mono"
                    {...register(`patterns.${kind}`)}
                  />
                </Field>
              ))}
              <Field id="seo-pattern-search" label={t(m.urls.types.search)}>
                <Input
                  id="seo-pattern-search"
                  className="font-mono"
                  {...register('patterns.search')}
                />
              </Field>
              <Controller
                control={control}
                name="locale_url_strategy"
                render={({ field }) => (
                  <div className="flex flex-col gap-2">
                    <span className="text-sm font-medium">{t(m.urls.localeStrategy)}</span>
                    <RadioGroup
                      aria-label={t(m.urls.localeStrategy)}
                      value={field.value}
                      onValueChange={field.onChange}
                      className="flex flex-col gap-2"
                    >
                      {(
                        [
                          ['path_prefix', t(m.urls.localePrefix)],
                          ['none', t(m.urls.localeNone)],
                        ] as const
                      ).map(([value, label]) => (
                        <label key={value} className="flex items-center gap-1.5 text-sm">
                          <RadioGroupItem value={value} aria-label={label} />
                          {label}
                        </label>
                      ))}
                    </RadioGroup>
                  </div>
                )}
              />
              <SwitchField
                control={control}
                name="prefix_default_locale"
                label={t(m.urls.prefixDefault)}
              />
              <SwitchField control={control} name="auto_redirect" label={t(m.urls.autoRedirect)} />
              <p className="text-muted-fg text-sm">{t(m.urls.autoRedirectHint)}</p>
            </>
          ) : null}

          {tab === 'robots' ? (
            <>
              <Field
                id="seo-robots"
                label={t(m.robots.text)}
                hint={t(m.robots.hint, {
                  variables: '{sitemap_index_url}, {storefront_url}',
                  channels: Object.keys(settings.robots_txt)
                    .filter((key) => key !== 'default')
                    .join(', '),
                })}
              >
                <Textarea
                  id="seo-robots"
                  rows={14}
                  className="font-mono"
                  placeholder={t(m.robots.placeholder)}
                  {...register('robots')}
                />
              </Field>
              {robotsIssues.length > 0 ? (
                <p role="note" className="text-warn-fg text-sm">
                  {t(m.robots.warnings, { lines: robotsIssues.join(', ') })}
                </p>
              ) : null}
            </>
          ) : null}

          {tab === 'sitemaps' ? (
            <>
              <SwitchField control={control} name="sitemap.enabled" label={t(m.sitemaps.enabled)} />
              <Field
                id="seo-sitemap-max"
                label={t(m.sitemaps.maxUrls)}
                hint={t(m.sitemaps.maxUrlsHint)}
              >
                <Input
                  id="seo-sitemap-max"
                  inputMode="numeric"
                  placeholder="10000"
                  {...register('sitemap.max_urls')}
                />
              </Field>
              <h2 className="text-sm font-semibold">{t(m.sitemaps.types)}</h2>
              {SITEMAP_CONFIG_TYPE_VALUES.map((type) => (
                <div key={type} className="grid items-end gap-3 md:grid-cols-[1fr_8rem_10rem]">
                  <SwitchField
                    control={control}
                    name={`sitemap.types.${type}.enabled`}
                    label={t(m.sitemaps.typeNames[type])}
                  />
                  <Field id={`seo-sitemap-priority-${type}`} label={t(m.sitemaps.priority)}>
                    <Input
                      id={`seo-sitemap-priority-${type}`}
                      inputMode="decimal"
                      {...register(`sitemap.types.${type}.priority`)}
                    />
                  </Field>
                  <Controller
                    control={control}
                    name={`sitemap.types.${type}.changefreq`}
                    render={({ field }) => (
                      <Field id={`seo-sitemap-freq-${type}`} label={t(m.sitemaps.changefreq)}>
                        <Select
                          aria-label={t(m.sitemaps.changefreq)}
                          value={field.value === '' ? 'default' : field.value}
                          onValueChange={(next) => {
                            field.onChange(next === 'default' ? '' : next);
                          }}
                          disabled={!canWrite}
                          options={[
                            { value: 'default', label: t(m.sitemaps.defaultFreq) },
                            ...SITEMAP_CHANGEFREQ_VALUES.map((value) => ({
                              value,
                              label: t(m.sitemaps.freqs[value]),
                            })),
                          ]}
                        />
                      </Field>
                    )}
                  />
                </div>
              ))}
              <Field
                id="seo-sitemap-custom"
                label={t(m.sitemaps.customUrls)}
                hint={t(m.sitemaps.customUrlsHint)}
              >
                <Textarea
                  id="seo-sitemap-custom"
                  rows={4}
                  className="font-mono"
                  {...register('sitemap.custom_urls')}
                />
              </Field>
              <Field
                id="seo-sitemap-exclude"
                label={t(m.sitemaps.excludePaths)}
                hint={t(m.sitemaps.excludePathsHint)}
              >
                <Textarea
                  id="seo-sitemap-exclude"
                  rows={4}
                  className="font-mono"
                  {...register('sitemap.exclude_paths')}
                />
              </Field>
            </>
          ) : null}

          {tab === 'titles' ? (
            <>
              <p className="text-muted-fg text-sm">{t(m.titles.localesHint)}</p>
              {TEMPLATE_KINDS.map((kind) => (
                <section key={kind} className="surface-card flex flex-col gap-3 p-4">
                  <h2 className="text-sm font-semibold">{t(m.titles.types[kind])}</h2>
                  <Field
                    id={`seo-title-${kind}`}
                    label={t(m.titles.title)}
                    hint={t(m.titles.variables, { variables: TEMPLATE_VARIABLES[kind] })}
                  >
                    <Input
                      id={`seo-title-${kind}`}
                      maxLength={255}
                      {...register(`titles.${kind}`)}
                    />
                  </Field>
                  <Field id={`seo-description-${kind}`} label={t(m.titles.descriptionTemplate)}>
                    <Input
                      id={`seo-description-${kind}`}
                      maxLength={500}
                      {...register(`descriptions.${kind}`)}
                    />
                  </Field>
                </section>
              ))}
              <SwitchField
                control={control}
                name="apply_template_to_custom_titles"
                label={t(m.titles.applyToCustom)}
              />
            </>
          ) : null}

          {tab === 'structured' ? (
            <>
              <h2 className="text-sm font-semibold">{t(m.structured.enabled)}</h2>
              <div className="grid gap-2 md:grid-cols-2">
                {SEO_STRUCTURED_DATA_KEYS.map((key) => (
                  <SwitchField
                    key={key}
                    control={control}
                    name={`structured.${key}`}
                    label={t(m.structured.kinds[key])}
                  />
                ))}
              </div>
              <h2 className="text-sm font-semibold">{t(m.structured.organization)}</h2>
              <Controller
                control={control}
                name="org.type"
                render={({ field }) => (
                  <Field id="seo-org-type" label={t(m.structured.orgType)}>
                    <Select
                      aria-label={t(m.structured.orgType)}
                      value={field.value}
                      onValueChange={field.onChange}
                      disabled={!canWrite}
                      options={ORG_TYPES.map((value) => ({
                        value,
                        label: t(m.structured.orgTypes[value]),
                      }))}
                    />
                  </Field>
                )}
              />
              <div className="grid gap-4 md:grid-cols-2">
                <Field id="seo-org-name" label={t(m.structured.name)}>
                  <Input id="seo-org-name" {...register('org.name')} />
                </Field>
                <Field id="seo-org-legal" label={t(m.structured.legalName)}>
                  <Input id="seo-org-legal" {...register('org.legal_name')} />
                </Field>
                <Field id="seo-org-url" label={t(m.structured.url)}>
                  <Input id="seo-org-url" type="url" {...register('org.url')} />
                </Field>
                <Field id="seo-org-vat" label={t(m.structured.vatId)}>
                  <Input id="seo-org-vat" {...register('org.vat_id')} />
                </Field>
                <Field id="seo-org-street" label={t(m.structured.street)}>
                  <Input id="seo-org-street" {...register('org.street')} />
                </Field>
                <Field id="seo-org-city" label={t(m.structured.city)}>
                  <Input id="seo-org-city" {...register('org.city')} />
                </Field>
                <Field id="seo-org-postal" label={t(m.structured.postalCode)}>
                  <Input id="seo-org-postal" {...register('org.postal_code')} />
                </Field>
                <Field id="seo-org-country" label={t(m.structured.country)}>
                  <Input id="seo-org-country" maxLength={2} {...register('org.country')} />
                </Field>
              </div>
              <Controller
                control={control}
                name="org.logo"
                render={({ field }) => (
                  <ImageField
                    label={t(m.structured.logo)}
                    client={client}
                    value={field.value}
                    onChange={field.onChange}
                    disabled={!canWrite}
                  />
                )}
              />
              <Field
                id="seo-org-same-as"
                label={t(m.structured.sameAs)}
                hint={t(m.structured.sameAsHint)}
              >
                <Textarea id="seo-org-same-as" rows={3} {...register('org.same_as')} />
              </Field>
              <SwitchField
                control={control}
                name="search_action"
                label={t(m.structured.searchAction)}
              />
              <Field id="seo-search-template" label={t(m.structured.searchTemplate)}>
                <Input
                  id="seo-search-template"
                  className="font-mono"
                  {...register('search_template')}
                />
              </Field>
              <SwitchField
                control={control}
                name="breadcrumbs_home"
                label={t(m.structured.breadcrumbsHome)}
              />
            </>
          ) : null}
        </fieldset>
        {canWrite ? (
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary">
              {t(m.save)}
            </Button>
            {message ? (
              <p role="status" className={message.ok ? 'text-sm' : 'text-bad text-sm'}>
                {message.text}
              </p>
            ) : null}
          </div>
        ) : null}
      </form>
      <ConfirmDialog
        open={confirmTypes !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTypes(null);
        }}
        title={t(m.urls.confirmTitle)}
        body={t(m.urls.confirmBody, {
          types: (confirmTypes ?? [])
            .map((kind) => t(m.urls.types[kind as (typeof PATTERN_KINDS)[number]]))
            .join(', '),
        })}
        confirmLabel={t(m.urls.confirm)}
        destructive
        onConfirm={() => {
          setConfirmTypes(null);
          void handleSubmit((values) => save(values, true))();
        }}
      />
    </>
  );
}

function SwitchField({
  control,
  name,
  label,
}: {
  control: Control<Values>;
  name:
    | 'prefix_default_locale'
    | 'apply_template_to_custom_titles'
    | 'search_action'
    | 'breadcrumbs_home'
    | 'auto_redirect'
    | 'sitemap.enabled'
    | `sitemap.types.${SitemapType}.enabled`
    | `structured.${(typeof SEO_STRUCTURED_DATA_KEYS)[number]}`;
  label: string;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={field.value} onCheckedChange={field.onChange} aria-label={label} />
          {label}
        </label>
      )}
    />
  );
}
