import { encodePublicId, type DashboardContext, type SwitchTargets } from '@commerce/contracts';
import { and, asc, db, desc, eq, ne, schema, sql } from '@commerce/db';
import type { DashboardDirectory } from './ports.js';

type TargetRow = {
  organization_id: string;
  organization_name: string;
  organization_slug: string;
  store_id: string | null;
  store_name: string | null;
  store_slug: string | null;
  environment_id: string | null;
  environment_name: string | null;
  environment_slug: string | null;
  environment_type: 'production' | 'staging' | 'development' | 'sandbox' | null;
  environment_region: string | null;
  environment_status: 'active' | 'maintenance' | 'suspended' | null;
};

/** A channel without a colour of its own. */
const DEFAULT_CHANNEL_COLOR = '#5B5BD6';

function dashboardStatus(status: string): DashboardContext['environment']['status'] {
  return status === 'maintenance' || status === 'suspended' ? status : 'active';
}

/**
 * F02.13: the organizations, stores, environments and the user the dashboard shows, read from the
 * tables of F02 and F01, with the channels and content locales of F05. The plan (F03) and the F26
 * manifest are not built yet: they answer their default values (91 rule 3).
 */
export const databaseDirectory: DashboardDirectory = {
  async context({ environment, principal }) {
    const [organization] = await db
      .select({ name: schema.organization.name, slug: schema.organization.slug })
      .from(schema.organization)
      .where(eq(schema.organization.id, environment.organizationId))
      .limit(1);
    const [store] = await db
      .select({ name: schema.store.name, slug: schema.store.slug })
      .from(schema.store)
      .where(eq(schema.store.id, environment.storeId))
      .limit(1);
    const [row] = await db
      .select()
      .from(schema.environment)
      .where(eq(schema.environment.id, environment.id))
      .limit(1);
    if (!organization || !store || !row) throw new Error('The environment disappeared.');
    const [user] = principal.actor.id
      ? await db
          .select()
          .from(schema.userAccount)
          .where(eq(schema.userAccount.id, principal.actor.id))
          .limit(1)
      : [];
    const [settings] = await db.select().from(schema.storeSettings).limit(1);
    const channels = await db
      .select()
      .from(schema.channel)
      .where(
        and(
          eq(schema.channel.environment_id, environment.id),
          ne(schema.channel.status, 'deleting'),
        ),
      )
      .orderBy(
        desc(schema.channel.is_default),
        asc(schema.channel.sort_order),
        asc(schema.channel.name),
      );
    const locales = await db
      .select()
      .from(schema.environmentLocale)
      .where(
        and(
          eq(schema.environmentLocale.environment_id, environment.id),
          eq(schema.environmentLocale.is_active, true),
        ),
      )
      .orderBy(
        desc(schema.environmentLocale.is_default),
        asc(schema.environmentLocale.sort_order),
        asc(schema.environmentLocale.locale),
      );
    const language = user?.dashboard_language ?? 'en';
    return {
      organization: { id: encodePublicId('org', environment.organizationId), ...organization },
      store: { id: encodePublicId('str', environment.storeId), ...store },
      environment: {
        id: encodePublicId('env', environment.id),
        name: row.name,
        slug: row.slug,
        type: row.type,
        region: row.region_code,
        status: dashboardStatus(row.status),
        banner: row.type === 'production' ? null : { data_may_be_reset: row.type === 'sandbox' },
      },
      user: {
        id: principal.actor.id ? encodePublicId('usr', principal.actor.id) : 'system',
        name: user?.full_name ?? user?.email ?? 'Staff',
        avatar: user?.avatar_url ?? null,
        dashboard_language: language,
        locale: user?.locale ?? 'en',
        timezone: user?.timezone ?? 'UTC',
      },
      i18n: {
        language,
        formatting_locale: user?.locale ?? language,
        direction: 'ltr',
        catalog_manifest: {},
        overrides_etag: null,
      },
      channel_scope: {
        restricted: false,
        channel_ids: channels.map((channel) => encodePublicId('chn', channel.id)),
      },
      channels: channels.map((channel) => ({
        id: encodePublicId('chn', channel.id),
        name: channel.name,
        slug: channel.slug,
        code: channel.code,
        currency: channel.currency_code,
        color: channel.color ?? DEFAULT_CHANNEL_COLOR,
        status: channel.status === 'active' ? ('active' as const) : ('inactive' as const),
      })),
      plan: { key: 'starter', entitlements: {} },
      store_settings: {
        store_name: settings?.store_name ?? store.name,
        timezone: settings?.timezone ?? 'UTC',
        logo_url: null,
        logo_dark_url: null,
        weight_unit: settings?.weight_unit ?? 'kg',
        dimension_unit: settings?.dimension_unit ?? 'cm',
      },
      content_locales: locales.length > 0 ? locales.map((locale) => locale.locale) : ['en'],
      default_locale: locales[0]?.locale ?? 'en',
      feature_flags: {},
    };
  },

  async switchTargets({ principal }) {
    if (principal.actor.id === null) return { organizations: [], stores: [], environments: [] };
    const found = await db.execute<TargetRow>(
      sql`select * from scope_resolution.switch_targets_of_user(${principal.actor.id}::uuid)`,
    );
    const targets: SwitchTargets = { organizations: [], stores: [], environments: [] };
    const seen = new Set<string>();
    const once = (key: string): boolean => {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    };
    for (const row of found.rows) {
      const organizationId = encodePublicId('org', row.organization_id);
      if (once(`o${row.organization_id}`)) {
        targets.organizations.push({
          id: organizationId,
          name: row.organization_name,
          slug: row.organization_slug,
        });
      }
      if (row.store_id && row.store_name && row.store_slug) {
        const storeId = encodePublicId('str', row.store_id);
        if (once(`s${row.store_id}`)) {
          targets.stores.push({
            id: storeId,
            organization_id: organizationId,
            name: row.store_name,
            slug: row.store_slug,
            logo_url: null,
            logo_dark_url: null,
          });
        }
        if (
          row.environment_id &&
          row.environment_name &&
          row.environment_slug &&
          row.environment_type &&
          row.environment_region &&
          row.environment_status &&
          once(`e${row.environment_id}`)
        ) {
          targets.environments.push({
            id: encodePublicId('env', row.environment_id),
            store_id: storeId,
            name: row.environment_name,
            slug: row.environment_slug,
            type: row.environment_type,
            region: row.environment_region,
            status: row.environment_status,
          });
        }
      }
    }
    return targets;
  },
};
