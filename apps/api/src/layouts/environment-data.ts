import { db, schema, sql } from '@commerce/db';
import type { EnvironmentDataProvider } from '../environments/providers.js';

/**
 * F27 §14 environment data (S-04): `seed` creates nothing (clients register and push from CI);
 * `export`/`import`/`reset`/`purge` move the clients, definition versions and layouts of one
 * environment. They run in the environment's scope. The provider interface of F02 declares only
 * `seed` so far; the clone, reset and purge slices (F02.14/F02.17) call the functions below.
 */

export type LayoutsExport = {
  storefront_client: Record<string, unknown>[];
  layout_definition_version: Record<string, unknown>[];
  storefront_layout: Record<string, unknown>[];
};

export async function exportLayoutsData(): Promise<LayoutsExport> {
  const clients = await db.select().from(schema.storefrontClient);
  const versions = await db.select().from(schema.layoutDefinitionVersion);
  const layouts = await db.select().from(schema.storefrontLayout);
  return {
    storefront_client: clients.map((row) => ({ ...row })),
    layout_definition_version: versions.map((row) => ({ ...row })),
    storefront_layout: layouts.map((row) => ({ ...row })),
  };
}

const dates = <T extends Record<string, unknown>>(row: T, keys: readonly string[]): T => {
  const copy: Record<string, unknown> = { ...row };
  for (const key of keys) {
    const value = copy[key];
    if (typeof value === 'string') copy[key] = new Date(value);
  }
  return copy as T;
};

/**
 * Imports an export into the current (empty) environment: rows keep their ids, the environment
 * column is the target's. Channels referenced by layouts must exist (clone copies F05 first).
 */
export async function importLayoutsData(data: LayoutsExport, environmentId: string): Promise<void> {
  type Client = typeof schema.storefrontClient.$inferInsert;
  type Version = typeof schema.layoutDefinitionVersion.$inferInsert;
  type Layout = typeof schema.storefrontLayout.$inferInsert;
  const stamps = ['created_at', 'updated_at', 'last_pushed_at', 'updated_event_at'];
  const clients = data.storefront_client.map((row) => dates(row, stamps) as Client);
  for (const client of clients) {
    await db
      .insert(schema.storefrontClient)
      .values({ ...client, environment_id: environmentId, active_definition_version_id: null });
  }
  for (const row of data.layout_definition_version) {
    const version = dates(row, stamps) as Version;
    await db
      .insert(schema.layoutDefinitionVersion)
      .values({ ...version, environment_id: environmentId });
  }
  for (const client of clients) {
    if (!client.active_definition_version_id || !client.id) continue;
    await db
      .update(schema.storefrontClient)
      .set({ active_definition_version_id: client.active_definition_version_id })
      .where(sql`${schema.storefrontClient.id} = ${client.id}`);
  }
  for (const row of data.storefront_layout) {
    const layout = dates(row, stamps) as Layout;
    await db.insert(schema.storefrontLayout).values({ ...layout, environment_id: environmentId });
  }
}

/** `reset` and `purge`: every client goes, and its versions and layouts with it (FK cascade). */
export async function resetLayoutsData(): Promise<number> {
  const removed = await db
    .delete(schema.storefrontClient)
    .returning({ id: schema.storefrontClient.id });
  return removed.length;
}

export const purgeLayoutsData = resetLayoutsData;

export const layoutsProvider: EnvironmentDataProvider = {
  key: 'F27.layouts',
  module: 'F27',
  entityTypes: ['storefront_client', 'layout_definition_version', 'storefront_layout'],
  scopeGroup: 'configuration',
  dependsOn: ['F09.media'],
  seed: () => Promise.resolve(),
};
