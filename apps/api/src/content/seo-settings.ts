import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_PATTERN_REDIRECTS,
  SeoOrganizationSchema,
  SeoAuditConfigSchema,
  SitemapConfigSchema,
  urlPatternRule,
  type SeoSettings,
  type seoSettingsGet,
  type seoSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { diffFields, emit, environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { ContentDependencies } from './ports.js';
import { PATTERN_KINDS, validatePatterns, validateTemplates } from './seo-templates.js';

// F21 §5.9 SEO settings (slice F21.4, MVP part): one row per environment, written on the first
// update; the column defaults apply until then. The operations expose the fields F21.4, F21.6,
// F21.8 and F21.9 use (spec "F21.4 as built", "F21.9 as built").

type Row = schema.SeoSettingsRow;
export type LoadedSeoSettings = Omit<Row, 'environment_id' | 'updated_at'> & {
  updated_at: Date | null;
};

const DEFAULTS: Omit<LoadedSeoSettings, 'updated_at'> = {
  url_patterns: schema.DEFAULT_URL_PATTERNS,
  locale_url_strategy: 'path_prefix',
  prefix_default_locale: false,
  trailing_slash: 'never',
  lowercase_paths: true,
  title_templates: schema.DEFAULT_TITLE_TEMPLATES,
  description_templates: {},
  apply_template_to_custom_titles: false,
  default_meta_description: {},
  default_og_image_asset_id: null,
  twitter_site: null,
  facebook_app_id: null,
  verification_tags: {},
  robots_txt: {},
  sitemap_config: {},
  hreflang_strategy: 'channel_locales',
  hreflang_groups: [],
  canonical_strategy: 'self',
  primary_channel_id: null,
  organization: {},
  website_search_action: schema.DEFAULT_WEBSITE_SEARCH_ACTION,
  breadcrumbs: schema.DEFAULT_BREADCRUMBS,
  structured_data_enabled: schema.DEFAULT_STRUCTURED_DATA_ENABLED,
  auto_redirect_on_slug_change: true,
  deleted_entity_behavior: schema.DEFAULT_DELETED_ENTITY_BEHAVIOR,
  audit_config: {},
  updated_by_type: null,
  updated_by_id: null,
  version: 1,
};

/** Fields of the operations; jsonb ones merge per top-level key. */
const MERGED = [
  'url_patterns',
  'title_templates',
  'description_templates',
  'default_meta_description',
  'verification_tags',
  'structured_data_enabled',
  'deleted_entity_behavior',
] as const;
const REPLACED = [
  'locale_url_strategy',
  'prefix_default_locale',
  'apply_template_to_custom_titles',
  'default_og_image_asset_id',
  'twitter_site',
  'facebook_app_id',
  'organization',
  'website_search_action',
  'breadcrumbs',
  'robots_txt',
  'sitemap_config',
  'auto_redirect_on_slug_change',
  'audit_config',
] as const;
const FIELDS = [...MERGED, ...REPLACED] as const;

/** The settings of the environment; the defaults until the first update. */
export async function loadSeoSettings(environmentId: string): Promise<LoadedSeoSettings> {
  const [row] = await db
    .select()
    .from(schema.seoSettings)
    .where(eq(schema.seoSettings.environment_id, environmentId))
    .limit(1);
  return row ?? { ...DEFAULTS, updated_at: null };
}

/** The effective URL patterns: stored ones over the §8.3.1 defaults. */
export const urlPatternsOf = (settings: LoadedSeoSettings): Record<string, string> => ({
  ...schema.DEFAULT_URL_PATTERNS,
  ...settings.url_patterns,
});

/** What the URL of a deleted entity of each kind does (BR-F21-45): stored over the defaults. */
export const deletedBehaviorOf = (settings: LoadedSeoSettings) =>
  ({
    ...schema.DEFAULT_DELETED_ENTITY_BEHAVIOR,
    ...settings.deleted_entity_behavior,
  }) as Required<SeoSettings['deleted_entity_behavior']>;

export function presentSeoSettings(row: LoadedSeoSettings): SeoSettings {
  return {
    url_patterns: urlPatternsOf(row),
    locale_url_strategy: row.locale_url_strategy === 'none' ? 'none' : 'path_prefix',
    prefix_default_locale: row.prefix_default_locale,
    title_templates: row.title_templates,
    description_templates: row.description_templates,
    apply_template_to_custom_titles: row.apply_template_to_custom_titles,
    default_meta_description: row.default_meta_description,
    default_og_image_asset_id:
      row.default_og_image_asset_id === null
        ? null
        : encodePublicId('ast', row.default_og_image_asset_id),
    twitter_site: row.twitter_site,
    facebook_app_id: row.facebook_app_id,
    verification_tags: row.verification_tags,
    organization: SeoOrganizationSchema.parse(row.organization),
    website_search_action: row.website_search_action,
    breadcrumbs: row.breadcrumbs,
    structured_data_enabled: {
      ...schema.DEFAULT_STRUCTURED_DATA_ENABLED,
      ...row.structured_data_enabled,
    },
    robots_txt: row.robots_txt,
    // Rows written before F21.9 hold `{}`; anything unreadable counts as the defaults.
    sitemap_config: SitemapConfigSchema.catch({}).parse(row.sitemap_config),
    auto_redirect_on_slug_change: row.auto_redirect_on_slug_change,
    audit_config: SeoAuditConfigSchema.catch({}).parse(row.audit_config),
    deleted_entity_behavior: deletedBehaviorOf(row),
    updated_at: row.updated_at ? row.updated_at.toISOString() : null,
    version: row.version,
  };
}

/** Merges a jsonb map per top-level key; `null`-free by schema. */
const merge = <T extends Record<string, unknown>>(before: T, patch: T | undefined): T =>
  patch === undefined ? before : { ...before, ...patch };

/** BR-F21-53: a change that needs a redirect per entity is refused above the limit. */
async function assertRedirectable(
  kind: (typeof PATTERN_KINDS)[number],
  before: string | undefined,
  after: string | undefined,
) {
  if (before === undefined || after === undefined || urlPatternRule(before, after)) return;
  const table = {
    product: schema.product,
    category: schema.category,
    collection: schema.collection,
    brand: schema.brand,
  }[kind];
  const count = await db.$count(table);
  if (count > MAX_PATTERN_REDIRECTS) {
    throw new ApiError({
      code: 'PLAN_LIMIT_EXCEEDED',
      field: `url_patterns.${kind}`,
      details: { limit: MAX_PATTERN_REDIRECTS, count },
    });
  }
}

export function seoSettingsHandlers(deps: ContentDependencies) {
  const get: OperationHandler<typeof seoSettingsGet> = async (_input, context) =>
    presentSeoSettings(await loadSeoSettings(environmentOf(context).id));

  const update: OperationHandler<typeof seoSettingsUpdate> = async (input, context) => {
    const environment = environmentOf(context);
    const stored = await loadSeoSettings(environment.id);
    const before = presentSeoSettings(stored);
    if (input.expected_version !== undefined && input.expected_version !== before.version) {
      throw new ApiError({ code: 'CONFLICT', details: { current_version: before.version } });
    }
    const next: SeoSettings = { ...before };
    for (const field of MERGED) {
      Object.assign(next, { [field]: merge(before[field], input[field]) });
    }
    for (const field of REPLACED) {
      if (input[field] !== undefined) Object.assign(next, { [field]: input[field] });
    }
    if (input.url_patterns !== undefined) {
      validatePatterns(next.url_patterns, schema.DEFAULT_URL_PATTERNS);
      const changed = PATTERN_KINDS.filter(
        (kind) => next.url_patterns[kind] !== before.url_patterns[kind],
      );
      if (changed.length > 0 && input.confirm_url_change !== true) {
        throw new ApiError({
          code: 'CONFIRMATION_REQUIRED',
          field: 'confirm_url_change',
          details: { changed_patterns: changed },
        });
      }
      for (const kind of changed) {
        await assertRedirectable(kind, before.url_patterns[kind], next.url_patterns[kind]);
      }
    }
    if (input.title_templates !== undefined) {
      validateTemplates('title_templates', next.title_templates);
    }
    if (input.description_templates !== undefined) {
      validateTemplates('description_templates', next.description_templates);
    }
    let ogImage = stored.default_og_image_asset_id;
    if (input.default_og_image_asset_id !== undefined) {
      ogImage = null;
      if (input.default_og_image_asset_id !== null) {
        const id = decodePublicId('ast', input.default_og_image_asset_id);
        const [asset] = id
          ? await db
              .select({ id: schema.asset.id })
              .from(schema.asset)
              .where(eq(schema.asset.id, id))
              .limit(1)
          : [];
        if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'default_og_image_asset_id' });
        ogImage = asset.id;
      }
    }
    const changes = diffFields(before, next, FIELDS);
    if (Object.keys(changes).length === 0) return before;

    const actor = context.principal.actor;
    const values = {
      url_patterns: next.url_patterns,
      locale_url_strategy: next.locale_url_strategy,
      prefix_default_locale: next.prefix_default_locale,
      title_templates: next.title_templates,
      description_templates: next.description_templates,
      apply_template_to_custom_titles: next.apply_template_to_custom_titles,
      default_meta_description: next.default_meta_description,
      default_og_image_asset_id: ogImage,
      twitter_site: next.twitter_site,
      facebook_app_id: next.facebook_app_id,
      verification_tags: next.verification_tags,
      organization: next.organization,
      website_search_action: next.website_search_action,
      breadcrumbs: next.breadcrumbs,
      structured_data_enabled: next.structured_data_enabled,
      robots_txt: next.robots_txt,
      sitemap_config: next.sitemap_config,
      auto_redirect_on_slug_change: next.auto_redirect_on_slug_change,
      audit_config: next.audit_config,
      deleted_entity_behavior: next.deleted_entity_behavior,
      updated_at: new Date(),
      updated_by_type: actor.type,
      updated_by_id: actor.id,
      version: before.version + 1,
    } as const;
    await db
      .insert(schema.seoSettings)
      .values({ environment_id: environment.id, ...values })
      .onConflictDoUpdate({ target: schema.seoSettings.environment_id, set: values });
    const after = presentSeoSettings(await loadSeoSettings(environment.id));
    await writeAudit(deps.audit, context, {
      operation: 'seo_settings.update',
      action: 'update',
      resource: { type: 'seo_settings', id: environment.id },
      before,
      after,
    });
    await emit(
      context,
      'seo_settings.updated',
      environment.id,
      { changed_fields: Object.keys(changes) },
      changes,
    );
    return after;
  };

  return { get, update };
}
