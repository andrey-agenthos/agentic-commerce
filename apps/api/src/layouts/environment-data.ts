import { db, schema, sql } from '@commerce/db';
import type { EnvironmentDataProvider } from '../environments/providers.js';

/**
 * F27 §14 environment data (S-04): `seed` creates nothing (clients register and push from CI);
 * `export`/`import`/`reset`/`purge` move the clients, definition versions, layouts, revisions and translations of one
 * environment. They run in the environment's scope. The provider interface of F02 declares only
 * `seed` so far; the clone, reset and purge slices (F02.14/F02.17) call the functions below.
 */

export type LayoutsExport = {
  storefront_client: Record<string, unknown>[];
  layout_definition_version: Record<string, unknown>[];
  storefront_layout: Record<string, unknown>[];
  storefront_layout_revision: Record<string, unknown>[];
  storefront_layout_translation: Record<string, unknown>[];
};

export async function exportLayoutsData(): Promise<LayoutsExport> {
  const clients = await db.select().from(schema.storefrontClient);
  const versions = await db.select().from(schema.layoutDefinitionVersion);
  const layouts = await db.select().from(schema.storefrontLayout);
  const revisions = await db
    .select()
    .from(schema.storefrontLayoutRevision)
    .orderBy(schema.storefrontLayoutRevision.number);
  const translations = await db.select().from(schema.storefrontLayoutTranslation);
  return {
    storefront_client: clients.map((row) => ({ ...row })),
    layout_definition_version: versions.map((row) => ({ ...row })),
    storefront_layout: layouts.map((row) => ({ ...row })),
    storefront_layout_revision: revisions.map((row) => ({ ...row })),
    storefront_layout_translation: translations.map((row) => ({ ...row })),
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
  type Revision = typeof schema.storefrontLayoutRevision.$inferInsert;
  type Translation = typeof schema.storefrontLayoutTranslation.$inferInsert;
  const stamps = ['created_at', 'updated_at', 'last_pushed_at', 'updated_event_at', 'published_at'];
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
  // Layouts first without their revision pointers, then the revisions, then the pointers.
  const layouts = data.storefront_layout.map((row) => dates(row, stamps) as Layout);
  for (const layout of layouts) {
    await db.insert(schema.storefrontLayout).values({
      ...layout,
      environment_id: environmentId,
      published_revision_id: null,
      draft_restored_from_revision_id: null,
    });
  }
  for (const row of data.storefront_layout_revision) {
    const revision = dates(row, stamps) as Revision;
    await db
      .insert(schema.storefrontLayoutRevision)
      .values({ ...revision, environment_id: environmentId });
  }
  for (const layout of layouts) {
    if (!layout.id || (!layout.published_revision_id && !layout.draft_restored_from_revision_id)) {
      continue;
    }
    await db
      .update(schema.storefrontLayout)
      .set({
        published_revision_id: layout.published_revision_id ?? null,
        draft_restored_from_revision_id: layout.draft_restored_from_revision_id ?? null,
      })
      .where(sql`${schema.storefrontLayout.id} = ${layout.id}`);
  }
  for (const row of data.storefront_layout_translation) {
    const translation = dates(row, stamps) as Translation;
    await db
      .insert(schema.storefrontLayoutTranslation)
      .values({ ...translation, environment_id: environmentId });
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
  entityTypes: [
    'storefront_client',
    'layout_definition_version',
    'storefront_layout',
    'storefront_layout_revision',
    'storefront_layout_translation',
  ],
  scopeGroup: 'configuration',
  dependsOn: ['F09.media'],
  seed: () => Promise.resolve(),
};
