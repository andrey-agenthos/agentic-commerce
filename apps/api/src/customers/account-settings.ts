import {
  ApiError,
  assertExpectedVersion,
  type CustomerAccountSettings,
  type customerAccountSettingsGet,
  type customerAccountSettingsUpdate,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import type { CustomerDependencies } from './ports.js';

// F14 §5.19 / §9.3 `customer_account_settings`, the authentication subset of F14.3. A missing row
// means every default; the first update writes it.

type SettingsRow = schema.CustomerAccountSettingsRow;

export const DEFAULT_ACCOUNT_SETTINGS: Omit<
  SettingsRow,
  'environment_id' | 'updated_at' | 'updated_by_type' | 'updated_by_id'
> = {
  password_login_enabled: true,
  password_min_length: 8,
  password_check_breached: true,
  require_email_confirmation: true,
  allow_login_without_confirmation: true,
  create_guest_profiles: true,
  guest_claim_mode: 'on_confirmation',
  session_ttl_days: 30,
  session_absolute_days: 90,
  session_ttl_without_remember_hours: 24,
  lockout_threshold: 10,
  lockout_minutes: 15,
  allowed_redirect_urls: [],
  account_deletion_path: '/account/delete/confirm',
  account_deletion_grace_days: 14,
  gdpr_export_link_ttl_days: 7,
  max_wishlists_per_customer: 20,
  anonymous_wishlist_ttl_days: 90,
  price_drop_threshold_percent: '5.0000',
  price_drop_cooldown_days: 7,
  version: 0,
};

export type AccountSettings = typeof DEFAULT_ACCOUNT_SETTINGS & { updated_at: Date | null };

export async function loadAccountSettings(environmentId: string): Promise<AccountSettings> {
  const [row] = await db
    .select()
    .from(schema.customerAccountSettings)
    .where(eq(schema.customerAccountSettings.environment_id, environmentId))
    .limit(1);
  if (!row) return { ...DEFAULT_ACCOUNT_SETTINGS, updated_at: null };
  return row;
}

export function presentAccountSettings(settings: AccountSettings): CustomerAccountSettings {
  return {
    password_login_enabled: settings.password_login_enabled,
    password_min_length: settings.password_min_length,
    password_check_breached: settings.password_check_breached,
    require_email_confirmation: settings.require_email_confirmation,
    allow_login_without_confirmation: settings.allow_login_without_confirmation,
    create_guest_profiles: settings.create_guest_profiles,
    guest_claim_mode: settings.guest_claim_mode as CustomerAccountSettings['guest_claim_mode'],
    session_ttl_days: settings.session_ttl_days,
    session_absolute_days: settings.session_absolute_days,
    session_ttl_without_remember_hours: settings.session_ttl_without_remember_hours,
    lockout_threshold: settings.lockout_threshold,
    lockout_minutes: settings.lockout_minutes,
    allowed_redirect_urls: settings.allowed_redirect_urls,
    account_deletion_path: settings.account_deletion_path,
    account_deletion_grace_days: settings.account_deletion_grace_days,
    gdpr_export_link_ttl_days: settings.gdpr_export_link_ttl_days,
    version: settings.version,
    updated_at: settings.updated_at ? new Date(settings.updated_at).toISOString() : null,
  };
}

/** An allow-list entry: an absolute https URL (http only for localhost outside production). */
export function checkRedirectPrefix(value: string, production: boolean): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return true;
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return url.protocol === 'http:' && local && !production;
}

/**
 * BR-F14-22: a `redirect_url` must start with one of the allowed prefixes, compared on the parsed
 * URL so `https://shop.example.com.evil.test` never matches `https://shop.example.com`.
 */
export function redirectAllowed(redirect: string, allowed: readonly string[]): boolean {
  let target: URL;
  try {
    target = new URL(redirect);
  } catch {
    return false;
  }
  if (target.username !== '' || target.password !== '') return false;
  return allowed.some((prefix) => {
    let base: URL;
    try {
      base = new URL(prefix);
    } catch {
      return false;
    }
    if (target.protocol !== base.protocol || target.host !== base.host) return false;
    const path = base.pathname;
    return (
      target.pathname === path || target.pathname.startsWith(path.endsWith('/') ? path : `${path}/`)
    );
  });
}

type UpdateInput = Parameters<OperationHandler<typeof customerAccountSettingsUpdate>>[0];

export function accountSettingsHandlers(deps: CustomerDependencies) {
  return {
    get: (async (_input, context) => {
      const environment = environmentOf(context);
      return presentAccountSettings(await loadAccountSettings(environment.id));
    }) satisfies OperationHandler<typeof customerAccountSettingsGet>,

    update: (async (input: UpdateInput, context) => {
      const environment = environmentOf(context);
      const production = environment.kind === 'production';
      await db
        .insert(schema.customerAccountSettings)
        .values({ environment_id: environment.id, version: 0 })
        .onConflictDoNothing();
      const [current] = await db
        .select()
        .from(schema.customerAccountSettings)
        .where(eq(schema.customerAccountSettings.environment_id, environment.id))
        .for('update');
      if (!current) throw new Error('customer_account_settings row');
      assertExpectedVersion(current.version, input.expected_version);
      const patch: Omit<UpdateInput, 'expected_version'> = { ...input };
      delete (patch as Partial<UpdateInput>).expected_version;
      const next = {
        session_ttl_days: patch.session_ttl_days ?? current.session_ttl_days,
        session_absolute_days: patch.session_absolute_days ?? current.session_absolute_days,
        require_email_confirmation:
          patch.require_email_confirmation ?? current.require_email_confirmation,
        allow_login_without_confirmation:
          patch.allow_login_without_confirmation ?? current.allow_login_without_confirmation,
        account_deletion_path: patch.account_deletion_path ?? current.account_deletion_path,
      };
      for (const [index, url] of (patch.allowed_redirect_urls ?? []).entries()) {
        if (!checkRedirectPrefix(url, production)) {
          throw invalid(`allowed_redirect_urls[${String(index)}]`, 'must_be_https');
        }
      }
      if (next.session_absolute_days < next.session_ttl_days) {
        throw invalid('session_absolute_days', 'shorter_than_session_ttl');
      }
      if (!next.allow_login_without_confirmation && !next.require_email_confirmation) {
        throw invalid('allow_login_without_confirmation', 'requires_email_confirmation');
      }
      if (!next.account_deletion_path.startsWith('/')) {
        throw invalid('account_deletion_path', 'must_be_path');
      }
      const [updated] = await db
        .update(schema.customerAccountSettings)
        .set({
          ...patch,
          ...(patch.allowed_redirect_urls
            ? { allowed_redirect_urls: [...new Set(patch.allowed_redirect_urls)] }
            : {}),
          version: current.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.customerAccountSettings.environment_id, environment.id))
        .returning();
      if (!updated) throw new ApiError({ code: 'NOT_FOUND' });
      await writeAudit(deps.audit, context, {
        operation: 'customer_account_settings.update',
        action: 'update',
        resource: {
          type: 'customer_account_settings',
          id: environment.id,
          display: 'customer_account_settings',
        },
        before: current,
        after: updated,
      });
      const presented = presentAccountSettings(updated);
      await emit(context, 'customer_account_settings.updated', environment.id, presented);
      return presented;
    }) satisfies OperationHandler<typeof customerAccountSettingsUpdate>,
  };
}
