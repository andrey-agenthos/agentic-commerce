import {
  ApiError,
  AutoPublishRulesSchema,
  type ReviewSettings,
  type reviewSettingsGet,
  type reviewSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { diffFields, emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { CustomerDependencies } from './ports.js';

// F14 §5.20 review settings (slice F14.12): one row per environment, written on the first update;
// until then the column defaults apply.

type SettingsRow = typeof schema.reviewSettings.$inferSelect;
const { DEFAULT_AUTO_PUBLISH_RULES } = schema;
export type LoadedReviewSettings = Omit<SettingsRow, 'environment_id' | 'updated_at'> & {
  updated_at: Date | null;
};

const FIELDS = [
  'reviews_enabled',
  'allow_guest_reviews',
  'require_verified_purchase',
  'verified_requires_fulfillment',
  'verified_excludes_refunded',
  'min_body_length',
  'max_body_length',
  'require_title',
  'allow_media',
  'max_images',
  'allow_video',
  'max_video_seconds',
  'auto_publish_mode',
  'auto_publish_rules',
  'profanity_filter_enabled',
  'profanity_custom_words',
  'profanity_allow_words',
  'profanity_action',
  'spam_filter_enabled',
  'spam_hold_threshold',
  'spam_reject_threshold',
  'external_moderation_enabled',
  'report_auto_hide_threshold',
  'allow_author_edit',
  'edit_window_days',
  'request_enabled',
  'request_delay_days',
  'request_fallback_days_after_fulfilled',
  'request_token_ttl_days',
  'request_max_products',
  'structured_data_enabled',
  'structured_data_min_reviews',
  'structured_data_max_reviews',
  'display_name_format',
  'bayesian_prior_weight',
] as const;

/** The column defaults of §5.20 (the migration's). */
export const DEFAULT_REVIEW_SETTINGS: Omit<LoadedReviewSettings, 'updated_at'> = {
  reviews_enabled: true,
  allow_guest_reviews: false,
  require_verified_purchase: false,
  verified_requires_fulfillment: true,
  verified_excludes_refunded: true,
  min_body_length: 0,
  max_body_length: 5000,
  require_title: false,
  allow_media: true,
  max_images: 6,
  allow_video: false,
  max_video_seconds: 60,
  auto_publish_mode: 'rules',
  auto_publish_rules: DEFAULT_AUTO_PUBLISH_RULES,
  profanity_filter_enabled: true,
  profanity_custom_words: [],
  profanity_allow_words: [],
  profanity_action: 'hold',
  spam_filter_enabled: true,
  spam_hold_threshold: '0.50',
  spam_reject_threshold: '0.90',
  external_moderation_enabled: false,
  report_auto_hide_threshold: 3,
  allow_author_edit: true,
  edit_window_days: 30,
  request_enabled: true,
  request_delay_days: 7,
  request_fallback_days_after_fulfilled: 14,
  request_token_ttl_days: 60,
  request_max_products: 5,
  structured_data_enabled: true,
  structured_data_min_reviews: 1,
  structured_data_max_reviews: 5,
  display_name_format: 'first_name_last_initial',
  bayesian_prior_weight: 10,
  version: 1,
};

/** The settings of the environment; the defaults until the first update. */
export async function loadReviewSettings(environmentId: string): Promise<LoadedReviewSettings> {
  const [row] = await db
    .select()
    .from(schema.reviewSettings)
    .where(eq(schema.reviewSettings.environment_id, environmentId))
    .limit(1);
  return row ?? { ...DEFAULT_REVIEW_SETTINGS, updated_at: null };
}

export function presentReviewSettings(row: LoadedReviewSettings): ReviewSettings {
  return {
    reviews_enabled: row.reviews_enabled,
    allow_guest_reviews: row.allow_guest_reviews,
    require_verified_purchase: row.require_verified_purchase,
    verified_requires_fulfillment: row.verified_requires_fulfillment,
    verified_excludes_refunded: row.verified_excludes_refunded,
    min_body_length: row.min_body_length,
    max_body_length: row.max_body_length,
    require_title: row.require_title,
    allow_media: row.allow_media,
    max_images: row.max_images,
    allow_video: row.allow_video,
    max_video_seconds: row.max_video_seconds,
    auto_publish_mode: row.auto_publish_mode,
    auto_publish_rules: AutoPublishRulesSchema.parse(row.auto_publish_rules),
    profanity_filter_enabled: row.profanity_filter_enabled,
    profanity_custom_words: row.profanity_custom_words,
    profanity_allow_words: row.profanity_allow_words,
    profanity_action: row.profanity_action,
    spam_filter_enabled: row.spam_filter_enabled,
    spam_hold_threshold: Number(row.spam_hold_threshold),
    spam_reject_threshold: Number(row.spam_reject_threshold),
    external_moderation_enabled: row.external_moderation_enabled,
    report_auto_hide_threshold: row.report_auto_hide_threshold,
    allow_author_edit: row.allow_author_edit,
    edit_window_days: row.edit_window_days,
    request_enabled: row.request_enabled,
    request_delay_days: row.request_delay_days,
    request_fallback_days_after_fulfilled: row.request_fallback_days_after_fulfilled,
    request_token_ttl_days: row.request_token_ttl_days,
    request_max_products: row.request_max_products,
    structured_data_enabled: row.structured_data_enabled,
    structured_data_min_reviews: row.structured_data_min_reviews,
    structured_data_max_reviews: row.structured_data_max_reviews,
    display_name_format: row.display_name_format,
    bayesian_prior_weight: row.bayesian_prior_weight,
    updated_at: row.updated_at ? row.updated_at.toISOString() : null,
    version: row.version,
  };
}

export function reviewSettingsHandlers(deps: CustomerDependencies) {
  return {
    get: (async (_input, context) =>
      presentReviewSettings(
        await loadReviewSettings(environmentOf(context).id),
      )) satisfies OperationHandler<typeof reviewSettingsGet>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const before = presentReviewSettings(await loadReviewSettings(environment.id));
      if (input.expected_version !== undefined && input.expected_version !== before.version) {
        throw new ApiError({
          code: 'CONFLICT',
          details: { current_version: before.version },
        });
      }
      const next = { ...before };
      for (const field of FIELDS) {
        const value = input[field];
        if (value !== undefined) Object.assign(next, { [field]: value });
      }
      if (next.min_body_length > next.max_body_length) {
        throw invalid('min_body_length', 'greater_than_max_body_length');
      }
      if (next.spam_reject_threshold < next.spam_hold_threshold) {
        throw invalid('spam_reject_threshold', 'below_hold_threshold');
      }
      const changes = diffFields(before, next, FIELDS);
      if (Object.keys(changes).length === 0) return before;
      const values = {
        ...Object.fromEntries(FIELDS.map((field) => [field, next[field]])),
        spam_hold_threshold: next.spam_hold_threshold.toFixed(2),
        spam_reject_threshold: next.spam_reject_threshold.toFixed(2),
        version: before.version + 1,
        updated_at: deps.now(),
      } as Omit<typeof schema.reviewSettings.$inferInsert, 'environment_id'>;
      await db
        .insert(schema.reviewSettings)
        .values({ environment_id: environment.id, ...values })
        .onConflictDoUpdate({ target: schema.reviewSettings.environment_id, set: values });
      const after = presentReviewSettings(await loadReviewSettings(environment.id));
      await writeAudit(deps.audit, context, {
        operation: 'review_settings.update',
        action: 'update',
        resource: { type: 'review_settings', id: environment.id },
        before,
        after,
      });
      await emit(
        context,
        'review_settings.updated',
        environment.id,
        { changed_fields: Object.keys(changes) },
        changes,
      );
      return after;
    }) satisfies OperationHandler<typeof reviewSettingsUpdate>,
  };
}
