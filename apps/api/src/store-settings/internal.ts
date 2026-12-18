import { db, eq, schema } from '@commerce/db';

// F05 in-process contract for other modules (03 C-27): what they need of the store settings, so
// they never read `store_settings` themselves.

/** The store's public name (F14.12 review replies sign with it); null when the settings row is missing. */
export async function storeDisplayName(environmentId: string): Promise<string | null> {
  const [row] = await db
    .select({ name: schema.storeSettings.store_name })
    .from(schema.storeSettings)
    .where(eq(schema.storeSettings.environment_id, environmentId))
    .limit(1);
  return row?.name ?? null;
}
