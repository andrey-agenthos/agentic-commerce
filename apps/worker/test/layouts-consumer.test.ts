import 'reflect-metadata';
import type { EventEnvelope } from '@commerce/contracts';
import { configureDatabase, closeDatabase, db, newId, runInScope, schema, sql } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions } from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { storefrontLayoutCleanupConsumer } from '../src/consumers/layouts.js';
import { purgeLayoutRevisions } from '../src/layout-retention.js';

/**
 * F27.3: the cleanup consumer (AC-F27-19 entity part, BR-F27-20, asset purge → needs_attention).
 * F27.4: revision retention (BR-F27-22). F27.5: a locale removed from a channel.
 */

const orgId = newId();
const envId = newId();
const scope = { kind: 'environment', organizationId: orgId, environmentId: envId } as const;
const productId = newId();
const assetId = 'ast_0000000000000000000000';
let database: TestDatabase;
let productLayout: string;
let homeLayout: string;

function envelope(type: string, subjectType: string, subjectId: string, data: unknown) {
  return {
    id: newId(),
    type,
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: orgId,
    environment_id: envId,
    actor: { type: 'system', id: null },
    subject: { type: subjectType, id: subjectId },
    sequence: 1,
    subject_sequence: 1,
    channel_id: null,
    data,
    changes: null,
    correlation_id: null,
    causation_id: null,
    is_test: false,
  } satisfies EventEnvelope;
}

const handle = (event: EventEnvelope) =>
  storefrontLayoutCleanupConsumer.handle(event, { attempt: 1, scope });

const inEnv = <T>(fn: () => Promise<T>) => runInScope(scope, fn);

async function outbox(type: string) {
  const rows = await inEnv(() =>
    db.execute<{ subject_id: string; data: Record<string, unknown> }>(
      sql`select subject_id, data from domain_event where type = ${type} order by sequence`,
    ),
  );
  return rows.rows;
}

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  const storeId = newId();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'layouts-worker-org',
      primary_email: 'o@example.com',
      default_region_code: 'eu-central',
      home_region_code: 'eu-central',
    }),
  );
  await runInScope({ kind: 'organization', organizationId: orgId }, async () => {
    await db.insert(schema.store).values({
      id: storeId,
      organization_id: orgId,
      name: 'Shop',
      slug: 'shop',
      default_region_code: 'eu-central',
    });
    await db.insert(schema.environment).values({
      id: envId,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await inEnv(async () => {
    const clientId = newId();
    await db
      .insert(schema.storefrontClient)
      .values({ id: clientId, environment_id: envId, key: 'shop', name: 'Shop' });
    const versionId = newId();
    await db.insert(schema.layoutDefinitionVersion).values({
      id: versionId,
      environment_id: envId,
      storefront_client_id: clientId,
      number: 1,
      definitions: {},
      definitions_hash: '0'.repeat(64),
      sdk_name: 'test',
      sdk_version: '1.0.0',
      compatibility_report: {},
    });
    const base = {
      environment_id: envId,
      storefront_client_id: clientId,
      draft_definition_version_id: versionId,
      preview_secret: 'x'.repeat(43),
    };
    productLayout = newId();
    homeLayout = newId();
    await db.insert(schema.storefrontLayout).values([
      {
        ...base,
        id: productLayout,
        target_type: 'product',
        target_id: productId,
        template_key: 'product',
        draft_document: { zones: {} },
      },
      {
        ...base,
        id: homeLayout,
        target_type: 'home',
        template_key: 'home',
        draft_document: { zones: { top: [{ fields: { image: { asset_id: assetId } } }] } },
      },
    ]);
  });
}, 120_000);

afterAll(async () => {
  await closeDatabase();
  await database.stop();
});

describe('storefront layout cleanup consumer', () => {
  it('deletes the per-entity layouts of a purged product and emits deleted, once', async () => {
    const purged = envelope('product.purged', 'product', productId, {});
    await handle(purged);
    await handle(purged);
    const left = await inEnv(() =>
      db.execute(sql`select id from storefront_layout where id = ${productLayout}::uuid`),
    );
    expect(left.rows).toHaveLength(0);
    const deleted = await outbox('storefront_layout.deleted');
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.data).toMatchObject({
      target: { type: 'product' },
      state: 'draft',
      client_key: 'shop',
    });
  });

  it('deletes the layouts of a deleted page', async () => {
    const pageId = newId();
    const layoutId = newId();
    await inEnv(() =>
      db.execute(sql`
        insert into storefront_layout (id, environment_id, storefront_client_id,
               draft_definition_version_id, preview_secret, target_type, target_id, template_key, draft_document)
        select ${layoutId}::uuid, environment_id, storefront_client_id, draft_definition_version_id,
               preview_secret, 'page', ${pageId}::uuid, 'page', '{"zones":{}}'::jsonb
          from storefront_layout where id = ${homeLayout}::uuid`),
    );
    await handle(envelope('page.deleted', 'page', pageId, {}));
    const left = await inEnv(() =>
      db.execute(sql`select id from storefront_layout where id = ${layoutId}::uuid`),
    );
    expect(left.rows).toHaveLength(0);
  });

  it('puts layouts that use a purged asset into needs_attention, once', async () => {
    const purged = envelope('asset.purged', 'asset', newId(), { asset_id: assetId });
    await handle(purged);
    await handle(purged);
    const row = await inEnv(() =>
      db.execute<{ attention_state: string; attention_reasons: { code: string }[] }>(
        sql`select attention_state, attention_reasons from storefront_layout where id = ${homeLayout}::uuid`,
      ),
    );
    expect(row.rows[0]?.attention_state).toBe('needs_attention');
    expect(row.rows[0]?.attention_reasons).toEqual([
      expect.objectContaining({ code: 'ASSET_DELETED', params: { asset_id: assetId } }),
    ]);
    const changed = await outbox('storefront_layout.attention_changed');
    expect(changed).toHaveLength(1);
    expect(changed[0]?.data).toMatchObject({ state: 'needs_attention' });
  });
});

describe('layout revision retention (BR-F27-22)', () => {
  it('keeps the last 365 days, the last 20 and the current revision', async () => {
    const ids = await inEnv(async () => {
      const version = await db.execute<{ id: string }>(
        sql`select draft_definition_version_id as id from storefront_layout where id = ${homeLayout}::uuid`,
      );
      const definitionVersionId = version.rows[0]?.id ?? '';
      const out: string[] = [];
      for (let number = 1; number <= 25; number += 1) {
        const id = newId();
        out.push(id);
        await db.insert(schema.storefrontLayoutRevision).values({
          id,
          environment_id: envId,
          storefront_layout_id: homeLayout,
          number,
          document: { format: 1, zones: {} },
          definition_version_id: definitionVersionId,
          // Revision 25 is recent; the others are past 365 days.
          published_at: new Date(Date.now() - (number === 25 ? 1 : 400) * 86_400_000),
          published_by_type: 'system',
        });
      }
      // Revision 3 is still the current one; a restored draft points at revision 2.
      await db.execute(sql`
        update storefront_layout set published_revision_id = ${out[2] ?? ''}::uuid,
               draft_restored_from_revision_id = ${out[1] ?? ''}::uuid
         where id = ${homeLayout}::uuid`);
      return out;
    });
    expect(await purgeLayoutRevisions()).toBe(4);
    const left = await inEnv(() =>
      db.execute<{ number: number }>(
        sql`select number from storefront_layout_revision where storefront_layout_id = ${homeLayout}::uuid order by number`,
      ),
    );
    expect(left.rows.map((row) => row.number)).toEqual([
      3, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
    ]);
    const layout = await inEnv(() =>
      db.execute<{ published: string | null; restored: string | null }>(
        sql`select published_revision_id as published, draft_restored_from_revision_id as restored
              from storefront_layout where id = ${homeLayout}::uuid`,
      ),
    );
    expect(layout.rows[0]).toEqual({ published: ids[2], restored: null });
    expect(await purgeLayoutRevisions()).toBe(0);
  });
});

describe('channel.locale_removed (F27.5)', () => {
  it("drops that locale's translations of the channel's layouts only", async () => {
    const channelId = newId();
    const scoped = newId();
    await inEnv(async () => {
      await db
        .insert(schema.environmentLocale)
        .values({ locale: 'en', sort_order: 0 })
        .onConflictDoNothing();
      await db.insert(schema.channel).values({
        id: channelId,
        environment_id: envId,
        name: 'PL',
        slug: 'pl',
        code: 'PL',
        currency_code: 'PLN',
        default_country: 'PL',
        default_locale: 'en',
      });
      const base = await db.execute<{
        storefront_client_id: string;
        draft_definition_version_id: string;
      }>(
        sql`select storefront_client_id, draft_definition_version_id from storefront_layout where id = ${homeLayout}::uuid`,
      );
      const first = base.rows[0] as {
        storefront_client_id: string;
        draft_definition_version_id: string;
      };
      await db.insert(schema.storefrontLayout).values({
        id: scoped,
        environment_id: envId,
        storefront_client_id: first.storefront_client_id,
        draft_definition_version_id: first.draft_definition_version_id,
        preview_secret: 'y'.repeat(43),
        target_type: 'home',
        channel_id: channelId,
        template_key: 'home',
        draft_document: { zones: {} },
      });
      for (const layoutId of [scoped, homeLayout]) {
        for (const locale of ['pl', 'de']) {
          await db
            .insert(schema.storefrontLayoutTranslation)
            .values({ environment_id: envId, storefront_layout_id: layoutId, locale });
        }
      }
    });
    const removed = envelope('channel.locale_removed', 'channel', channelId, {
      channel_id: 'chn_x',
      locale: 'pl',
    });
    await handle(removed);
    await handle(removed);
    const left = await inEnv(() =>
      db.execute<{ layout: string; locale: string }>(sql`
        select storefront_layout_id as layout, locale from storefront_layout_translation
         order by storefront_layout_id = ${scoped}::uuid, locale`),
    );
    expect(left.rows).toEqual([
      { layout: homeLayout, locale: 'de' },
      { layout: homeLayout, locale: 'pl' },
      { layout: scoped, locale: 'de' },
    ]);
  });
});
