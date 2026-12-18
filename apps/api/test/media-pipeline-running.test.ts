import 'reflect-metadata';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDatabase, configureDatabase, db, newId, runInScope, schema } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import { ensureEventPartitions, seedEventTypes } from '@commerce/events';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken, hashToken } from '../src/api-keys/token.js';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER, loadConfig } from '../src/config.js';
import type { EnvironmentResolver, ResolvedEnvironment } from '../src/gateway/ports.js';
import { provisionMedia } from '../src/media/provisioning.js';

// B1A.18: outside tests the API runs the F09.3 ingestion pipeline on its own, from the config.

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
const BASE_ENV = { DATABASE_URL_APP: 'postgres://unused' };

let database: TestDatabase;
let app: NestFastifyApplication;
let token: string;
let mediaDir: string;

type Json = Record<string, unknown>;
async function call(method: 'GET' | 'POST', url: string, body?: Json): Promise<Json> {
  const response = await app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', authorization: `Bearer ${token}` },
    ...(body ? { payload: body } : {}),
  });
  return response.json<Json>();
}

describe('MEDIA_PIPELINE_INTERVAL_MS', () => {
  it('runs the pipeline every 2 s by default and turns it off with 0', () => {
    expect(loadConfig(BASE_ENV).mediaPipelineIntervalMs).toBe(2000);
    expect(
      loadConfig({ ...BASE_ENV, MEDIA_PIPELINE_INTERVAL_MS: '250' }).mediaPipelineIntervalMs,
    ).toBe(250);
    expect(
      loadConfig({ ...BASE_ENV, MEDIA_PIPELINE_INTERVAL_MS: '0' }).mediaPipelineIntervalMs,
    ).toBe(0);
    expect(() => loadConfig({ ...BASE_ENV, MEDIA_PIPELINE_INTERVAL_MS: '-1' })).toThrow();
  });
});

describe('an app built from the config', () => {
  beforeAll(async () => {
    database = await startTestDatabase();
    configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
    await ensureEventPartitions();
    await seedEventTypes();
    await runInScope({ kind: 'platform' }, () =>
      db.insert(schema.organization).values({
        id: orgId,
        name: 'Org',
        slug: 'pipeline-running-org',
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
    await runInScope({ kind: 'environment', organizationId: orgId, environmentId: env.id }, () =>
      provisionMedia(),
    );
    const unlimited = {
      take: () =>
        Promise.resolve({ allowed: true, remaining: 1000, resetSeconds: 0, retryAfterSeconds: 0 }),
    };
    mediaDir = await mkdtemp(join(tmpdir(), 'media-running-'));
    app = await createApp(
      {
        logLevel: 'silent',
        platformDomain: 'example.test',
        mediaPipelineIntervalMs: 50,
        mediaStorageDir: mediaDir,
      },
      { environments, rateLimitStore: unlimited },
    );
    await app.init();
    const generated = generateToken('restricted', 'live');
    await runInScope({ kind: 'organization', organizationId: orgId }, () =>
      db.insert(schema.apiKey).values({
        id: newId(),
        organization_id: orgId,
        store_id: storeId,
        environment_id: env.id,
        kind: 'restricted',
        mode: 'live',
        name: 'media writer',
        token_prefix: generated.prefix as 'rk_live_',
        token_hint: generated.hint,
        secret_hash: hashToken(generated.token, DEVELOPMENT_API_KEY_PEPPER),
        hash_key_id: 'v1',
        permissions: ['assets:read', 'assets:write'],
      }),
    );
    token = generated.token;
  });

  afterAll(async () => {
    await app.close().catch(() => undefined);
    await closeDatabase().catch(() => undefined);
    await database.stop();
    await rm(mediaDir, { recursive: true, force: true });
  });

  it('makes an uploaded image ready without anyone driving the pipeline', async () => {
    const png = await sharp({
      create: { width: 40, height: 20, channels: 3, background: '#d42a2c' },
    })
      .png()
      .toBuffer();
    const uploaded = await call('POST', '/asset/upload-inline', {
      filename: 'logo.png',
      content_base64: png.toString('base64'),
    });
    const created = uploaded['asset'] as Json;
    const id = String(created['id']);
    expect(created['status']).toBe('processing');

    let asset: Json = {};
    for (let attempt = 0; attempt < 100; attempt += 1) {
      asset = await call('GET', `/asset/${id}`);
      if (asset['status'] !== 'processing') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(asset['status']).toBe('ready');
    expect(asset['width']).toBe(40);
    expect(asset['height']).toBe(20);
    // B1A.19: the objects are files in MEDIA_STORAGE_DIR, there after a restart.
    const files = await readdir(join(mediaDir, 'objects'), { recursive: true });
    expect(files.length).toBeGreaterThan(0);
  });
});
