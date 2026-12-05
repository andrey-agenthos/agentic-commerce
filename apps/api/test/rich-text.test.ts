import 'reflect-metadata';
import { encodePublicId, RICH_TEXT_FIELD_POLICIES } from '@commerce/contracts';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken, type EnvironmentKeyKind } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { FIELD_POLICY_KEYS } from '@commerce/rich-text';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { provisionMedia } from '../src/media/provisioning.js';

const orgId = newId();
const storeId = newId();
const env: ResolvedEnvironment = {
  id: newId(),
  organizationId: orgId,
  storeId,
  kind: 'production',
  status: 'active',
};
const environments: EnvironmentResolver = {
  byHost: (host) => Promise.resolve(host === '127.0.0.1' ? env : null),
  byId: (id) => Promise.resolve(id === env.id ? env : null),
};

let database: TestDatabase;
let app: NestFastifyApplication;
let writer: string;
let reader: string;
let noAssets: string;

async function seedKey(permissions: string[]): Promise<string> {
  const kind: EnvironmentKeyKind = 'restricted';
  const generated = generateToken(kind, 'live');
  await runInScope({ kind: 'organization', organizationId: orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: orgId,
      store_id: storeId,
      environment_id: env.id,
      kind,
      mode: 'live',
      name: `seed ${permissions.join(',')}`,
      token_prefix: generated.prefix as 'sk_live_',
      token_hint: generated.hint,
      secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
      hash_key_id: 'v1',
      permissions,
    }),
  );
  return generated.token;
}

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- response bodies are untyped JSON */
type Json = Record<string, any>;
async function call(
  token: string | undefined,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  body?: Json,
): Promise<{ status: number; body: Json }> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(body ? { payload: body } : {}),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}
const post = (url: string, body: Json = {}) => call(writer, 'POST', url, body);
const errorOf = (body: Json) =>
  (body['errors'] as { code: string; field?: string; details?: Json }[])[0];

const inEnvironment = <T>(fn: () => Promise<T>) =>
  runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, fn);

async function insertAsset(values: Partial<typeof schema.asset.$inferInsert> = {}) {
  const [row] = await inEnvironment(() =>
    db
      .insert(schema.asset)
      .values({
        kind: 'image',
        status: 'ready',
        source: 'upload',
        name: 'Photo',
        seo_filename: 'photo',
        ...values,
      })
      .returning(),
  );
  if (!row) throw new Error('insert failed');
  return row;
}
const aid = (id: string) => encodePublicId('ast', id);

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  await ensureEventPartitions();
  await seedEventTypes();
  await runInScope({ kind: 'platform' }, () =>
    db.insert(schema.organization).values({
      id: orgId,
      name: 'Org',
      slug: 'rich-text-org',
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
      id: env.id,
      organization_id: orgId,
      store_id: storeId,
      name: 'Production',
      slug: 'production',
      type: 'production',
      region_code: 'eu-central',
      platform_version: '1.0.0',
    });
  });
  await inEnvironment(() => provisionMedia());
  // The gateway's request buckets (F04.7) are not under test here; they would answer first.
  const unlimited = {
    take: () =>
      Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
  };
  app = await createApp(
    { logLevel: 'silent', platformDomain: 'example.test' },
    { environments, rateLimitStore: unlimited },
  );
  await app.init();
  await app.listen({ port: 0, host: '0.0.0.0' });
  writer = await seedKey(['assets:read', 'assets:write']);
  reader = await seedKey(['assets:read']);
  noAssets = await seedKey(['pages:read']);
});

afterAll(async () => {
  await app.close().catch(() => undefined);
  await closeDatabase().catch(() => undefined);
  await database.stop();
});

const AAA = 'AAAAAAAAAAAAAAAAAAAAAA';
const product = `prd_${'B'.repeat(22)}`;

describe('rich_text.validate (F21.1)', () => {
  it('AC-F21-06: strips a script with a warning; rejects an unknown block with its path', async () => {
    const stripped = await post('/rich-text/validate', {
      field_policy: 'page.content',
      document: {
        blocks: [
          { type: 'paragraph', data: { text: 'Hello <b>there</b><script>alert(1)</script>' } },
        ],
      },
    });
    expect(stripped.status).toBe(200);
    expect(stripped.body['document'].blocks[0]).toMatchObject({
      type: 'paragraph',
      data: { text: 'Hello <b>there</b>' },
    });
    expect(stripped.body['document'].blocks[0].id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(stripped.body['warnings']).toEqual([
      expect.objectContaining({
        code: 'CONTENT_STRIPPED',
        field: 'document.blocks[0].data.text',
        details: { removed: ['script'] },
      }),
    ]);
    expect(stripped.body['plaintext']).toBe('Hello there');

    const unknown = await post('/rich-text/validate', {
      field_policy: 'page.content',
      document: {
        blocks: [
          { type: 'paragraph', data: { text: 'ok' } },
          { type: 'sparkles', data: {} },
        ],
      },
    });
    expect(unknown.status).toBe(422);
    expect(errorOf(unknown.body)).toMatchObject({
      code: 'BLOCK_TYPE_UNKNOWN',
      field: 'document.blocks[1].type',
    });
  });

  it('AC-F21-07: an image block with a private asset is ASSET_PRIVATE; trashed, missing and wrong kinds are refused too', async () => {
    const priv = await insertAsset({ visibility: 'private', name: 'Secret' });
    const pub = await insertAsset({ name: 'Public' });
    const trashed = await insertAsset({ name: 'Trashed', deleted_at: new Date() });
    const video = await insertAsset({ name: 'Clip', kind: 'video' });
    const image = (id: string) => ({ type: 'image', data: { asset_id: id } });
    const response = await post('/rich-text/validate', {
      field_policy: 'page.content',
      document: {
        blocks: [
          image(aid(priv.id)),
          image(aid(pub.id)),
          image(aid(trashed.id)),
          image(aid(video.id)),
          image(`ast_${AAA}`),
        ],
      },
    });
    expect(response.status).toBe(422);
    expect(
      (response.body['errors'] as { code: string; field: string }[]).map((e) => [e.code, e.field]),
    ).toEqual([
      ['ASSET_PRIVATE', 'document.blocks[0].data.asset_id'],
      ['ASSET_TRASHED', 'document.blocks[2].data.asset_id'],
      ['KIND_MISMATCH', 'document.blocks[3].data.asset_id'],
      ['INVALID_REFERENCE', 'document.blocks[4].data.asset_id'],
    ]);
    const ok = await post('/rich-text/validate', {
      field_policy: 'page.content',
      document: {
        blocks: [image(aid(pub.id)), { type: 'product', data: { product_id: product } }],
      },
    });
    expect(ok.status).toBe(200);
    expect(ok.body['asset_refs']).toEqual([
      { asset_id: aid(pub.id), field: 'document.blocks[0].data.asset_id', block_type: 'image' },
    ]);
    expect(ok.body['entity_refs']).toEqual([
      { entity_type: 'product', id: product, field: 'document.blocks[1].data.product_id' },
    ]);
  });

  it('applies the field policy and the html permission of the caller', async () => {
    const grid = await post('/rich-text/validate', {
      field_policy: 'product.description',
      document: {
        blocks: [{ type: 'product_grid', data: { source: 'manual', product_ids: [product] } }],
      },
    });
    expect(errorOf(grid.body)).toMatchObject({ code: 'BLOCK_TYPE_NOT_ALLOWED' });
    const html = await post('/rich-text/validate', {
      field_policy: 'page.content',
      document: { blocks: [{ type: 'html', data: { html: '<p>x</p>' } }] },
    });
    expect(html.status).toBe(403);
    expect(errorOf(html.body)).toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(
      (await post('/rich-text/validate', { field_policy: 'nope', document: { blocks: [] } }))
        .status,
    ).toBe(422);
    expect(
      (
        await call(reader, 'POST', '/rich-text/validate', {
          field_policy: 'page.content',
          document: { blocks: [] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call(noAssets, 'POST', '/rich-text/validate', {
          field_policy: 'page.content',
          document: { blocks: [] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await call(undefined, 'POST', '/rich-text/validate', {
          field_policy: 'page.content',
          document: { blocks: [] },
        })
      ).status,
    ).toBe(401);
  });

  it('keeps the field policies of the contract and of the library in step', () => {
    expect([...RICH_TEXT_FIELD_POLICIES].sort()).toEqual([...FIELD_POLICY_KEYS].sort());
  });
});

describe('rich_text.render_html (F21.1)', () => {
  it('renders the normalized document', async () => {
    const response = await post('/rich-text/render-html', {
      document: {
        blocks: [
          { type: 'header', data: { text: 'Choose', level: 2 } },
          { type: 'paragraph', data: { text: 'Fit <i>matters</i>' } },
          { type: 'faq', data: { items: [{ question: 'Returns?', answer: 'Yes' }] } },
        ],
      },
    });
    expect(response.status).toBe(200);
    const html = response.body['html'] as string;
    expect(html).toMatch(
      /^<h2>Choose<\/h2><p>Fit <i>matters<\/i><\/p><div data-block-id="[0-9A-Za-z]{10}" data-block="faq"><details><summary>Returns\?<\/summary>Yes<\/details><\/div>$/,
    );
  });
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access -- end of the untyped JSON helpers */
