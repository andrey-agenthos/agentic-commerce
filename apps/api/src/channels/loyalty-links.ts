import { decodePublicId } from '@commerce/contracts';
import { and, db, eq, inArray, schema } from '@commerce/db';
import type { LoyaltyChannels } from '../loyalty/ports.js';

// F05 side of the F20 `LoyaltyChannels` port: channel existence, currency and storefront URL.

export class DatabaseLoyaltyChannels implements LoyaltyChannels {
  async currencies(environmentId: string, ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await db
      .select({ id: schema.channel.id, currency: schema.channel.currency_code })
      .from(schema.channel)
      .where(
        and(eq(schema.channel.environment_id, environmentId), inArray(schema.channel.id, [...ids])),
      );
    return new Map(rows.map((row) => [row.id, row.currency]));
  }

  async resolve(environmentId: string, ref: string): Promise<string | undefined> {
    const id = decodePublicId('chn', ref);
    const [row] = await db
      .select({ id: schema.channel.id })
      .from(schema.channel)
      .where(
        and(
          eq(schema.channel.environment_id, environmentId),
          id ? eq(schema.channel.id, id) : eq(schema.channel.slug, ref),
        ),
      )
      .limit(1);
    return row?.id;
  }

  async storefrontUrl(channelId: string): Promise<string | null> {
    const [row] = await db
      .select({ baseUrl: schema.channel.storefront_base_url })
      .from(schema.channel)
      .where(eq(schema.channel.id, channelId))
      .limit(1);
    if (row?.baseUrl) return row.baseUrl;
    const [store] = await db
      .select({ url: schema.storeSettings.storefront_url })
      .from(schema.storeSettings)
      .limit(1);
    return store?.url ?? null;
  }

  async timezone(environmentId: string): Promise<string> {
    const [row] = await db
      .select({ timezone: schema.storeSettings.timezone })
      .from(schema.storeSettings)
      .where(eq(schema.storeSettings.environment_id, environmentId))
      .limit(1);
    return row?.timezone ?? 'UTC';
  }
}
