import { encodePublicId, type HostedCheckoutChannelSettings } from '@commerce/contracts';
import { and, db, eq, schema } from '@commerce/db';

// F30 §5.1, §5.3 rows, created lazily with the defaults of the spec.

export type SettingsRow = schema.HostedCheckoutSettingsRow;
export type ChannelSettingsRow = schema.HostedCheckoutChannelSettingsRow;

export async function settingsRow(environmentId: string): Promise<SettingsRow> {
  const [found] = await db
    .select()
    .from(schema.hostedCheckoutSettings)
    .where(eq(schema.hostedCheckoutSettings.environment_id, environmentId))
    .limit(1);
  if (found) return found;
  await db
    .insert(schema.hostedCheckoutSettings)
    .values({ environment_id: environmentId })
    .onConflictDoNothing();
  const [created] = await db
    .select()
    .from(schema.hostedCheckoutSettings)
    .where(eq(schema.hostedCheckoutSettings.environment_id, environmentId))
    .limit(1);
  return created as SettingsRow;
}

export async function channelSettingsRow(
  environmentId: string,
  channelId: string,
): Promise<ChannelSettingsRow> {
  const where = and(
    eq(schema.hostedCheckoutChannelSettings.environment_id, environmentId),
    eq(schema.hostedCheckoutChannelSettings.channel_id, channelId),
  );
  const [found] = await db.select().from(schema.hostedCheckoutChannelSettings).where(where);
  if (found) return found;
  await db
    .insert(schema.hostedCheckoutChannelSettings)
    .values({ environment_id: environmentId, channel_id: channelId })
    .onConflictDoNothing();
  const [created] = await db.select().from(schema.hostedCheckoutChannelSettings).where(where);
  return created as ChannelSettingsRow;
}

/** The checkout URL base of an environment (§8.1 platform host until F02 domains). */
export function checkoutBase(platformUrl: string, environmentId: string): string {
  return `${platformUrl.replace(/\/$/, '')}/${encodePublicId('env', environmentId)}`;
}

export function presentChannelSettings(
  row: ChannelSettingsRow,
  channelSlug: string,
  host: string,
): HostedCheckoutChannelSettings {
  return {
    channel_id: encodePublicId('chn', row.channel_id),
    channel_slug: channelSlug,
    enabled: row.enabled,
    domain_id: row.domain_id,
    host,
    store_url: row.store_url,
    cart_url: row.cart_url,
    confirmation_mode: row.confirmation_mode,
    success_url_template: row.success_url_template,
    allowed_return_origins: row.allowed_return_origins,
    recovery_target: row.recovery_target,
    version: row.version,
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

/** `https://host[:port]` of a URL, or null. */
export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.origin === 'null' ? null : parsed.origin;
  } catch {
    return null;
  }
}
