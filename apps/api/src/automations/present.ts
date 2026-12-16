import {
  encodePublicId,
  type AttributeDefinition,
  type AutomationSettings,
  type TrackedEventDefinition,
  type Person,
  type Profile,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';
import type { CustomerSummary } from './ports.js';
import { normalizePropertiesSchema } from './validation.js';

const iso = (value: Date | null): string | null => (value ? value.toISOString() : null);

export function presentSettings(row: schema.AutomationSettingsRow): AutomationSettings {
  return {
    tracking_consent_mode: row.tracking_consent_mode,
    event_retention_days: row.event_retention_days,
    message_body_retention_days: row.message_body_retention_days,
    auto_register_events: row.auto_register_events,
    auto_register_attributes: row.auto_register_attributes,
    bot_filtering_enabled: row.bot_filtering_enabled,
    auto_capture: row.auto_capture as AutomationSettings['auto_capture'],
    tracking_health_thresholds:
      row.tracking_health_thresholds as AutomationSettings['tracking_health_thresholds'],
    attribution_click_window_hours: row.attribution_click_window_hours,
    attribution_open_window_hours: row.attribution_open_window_hours,
    attribution_event: row.attribution_event,
    attribution_include_transactional: row.attribution_include_transactional,
    default_timezone_fallback: row.default_timezone_fallback,
    quiet_hours: row.quiet_hours,
    send_time_default_hour: row.send_time_default_hour,
    sandbox_allowlist: row.sandbox_allowlist as AutomationSettings['sandbox_allowlist'],
    is_marketing_paused: row.is_marketing_paused,
    link_tracking_default: row.link_tracking_default,
    open_tracking_default: row.open_tracking_default,
    utm_defaults: row.utm_defaults as AutomationSettings['utm_defaults'],
    preference_center: row.preference_center as AutomationSettings['preference_center'],
    one_click_unsubscribe_scope: row.one_click_unsubscribe_scope,
    double_opt_in: row.double_opt_in,
    sunset_policy: row.sunset_policy as AutomationSettings['sunset_policy'],
    profile_trait_settings:
      row.profile_trait_settings as AutomationSettings['profile_trait_settings'],
    reporting_currency: row.reporting_currency,
    channel_locale_policy: row.channel_locale_policy as AutomationSettings['channel_locale_policy'],
    template_variables: row.template_variables as AutomationSettings['template_variables'],
    version: row.version,
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentAttribute(
  row: schema.CustomerAttributeDefinitionRow,
  typeLocked: boolean,
): AttributeDefinition {
  return {
    key: row.key,
    label: row.label,
    description: row.description,
    data_type: row.data_type,
    enum_options: row.enum_options ?? null,
    is_pii: row.is_pii,
    is_writable_from_storefront: row.is_writable_from_storefront,
    is_writable_by_customer: row.is_writable_by_customer,
    status: row.status,
    default_value: row.default_value ?? null,
    usage_count: row.usage_count,
    is_type_locked: typeLocked,
    sort: row.sort,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function presentEvent(row: schema.EventDefinitionRow): TrackedEventDefinition {
  return {
    id: encodePublicId('evd', row.id),
    name: row.name,
    kind: row.kind,
    display_name: row.display_name,
    description: row.description,
    status: row.status,
    is_system: row.is_system,
    properties_schema: normalizePropertiesSchema(row.properties_schema),
    enforcement: row.enforcement,
    allowed_sources: row.allowed_sources as TrackedEventDefinition['allowed_sources'],
    first_seen_at: iso(row.first_seen_at),
    last_seen_at: iso(row.last_seen_at),
    volume_30d: row.volume_30d,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

/** A profile that does not exist yet reads as the defaults (it is created on first write). */
export function presentProfile(row: schema.CustomerProfileRow | null): Profile {
  return {
    attributes: row?.attributes ?? {},
    traits: row?.traits ?? {},
    timezone: row?.timezone ?? null,
    timezone_source: row?.timezone_source ?? null,
    locale: row?.locale ?? null,
    first_seen_at: iso(row?.first_seen_at ?? null),
    last_seen_at: iso(row?.last_seen_at ?? null),
    last_order_at: iso(row?.last_order_at ?? null),
    orders_count: row?.orders_count ?? 0,
    ltv_reporting_amount: row?.ltv_reporting_amount ?? '0',
    aov_reporting_amount: row?.aov_reporting_amount ?? null,
    rfm_segment: row?.rfm_segment ?? null,
    rfm_score: row?.rfm_score ?? null,
    predicted_next_order_at: iso(row?.predicted_next_order_at ?? null),
    engagement_status: row?.engagement_status ?? 'new',
    last_email_open_at: iso(row?.last_email_open_at ?? null),
    last_email_click_at: iso(row?.last_email_click_at ?? null),
    best_send_hour: row?.best_send_hour ?? null,
    is_test_profile: row?.is_test_profile ?? false,
    traits_computed_at: iso(row?.traits_computed_at ?? null),
    version: row?.version ?? 0,
    updated_at: iso(row?.updated_at ?? null),
  };
}

export function presentPerson(
  customer: CustomerSummary,
  profile: schema.CustomerProfileRow | null,
): Person {
  return {
    customer_id: encodePublicId('cus', customer.id),
    customer: {
      email: customer.email,
      phone: customer.phone,
      first_name: customer.first_name,
      last_name: customer.last_name,
      locale: customer.locale,
      is_guest_profile: customer.is_guest_profile,
      status: customer.status,
      created_at: customer.created_at.toISOString(),
    },
    profile: presentProfile(profile),
  };
}
