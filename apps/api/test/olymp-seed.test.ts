import 'reflect-metadata';
import { closeDatabase, configureDatabase } from '@commerce/db';
import { startTestDatabase, type TestDatabase } from '@commerce/db/testing';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { DEVELOPMENT_API_KEY_PEPPER } from '../src/config.js';
import { seedDemoTenant, seedDevUser } from '../src/seed/dev-seed.js';
import { OLYMP_STORES, seedOlympStores, type OlympSeedStore } from '../src/seed/olymp-seed.js';

// The Olymp Sport dev seed (web-shop-app W0.3): two stores with active production environments
// whose secret keys open the Admin API on the environment host.

const PLATFORM = 'example.test';
const pepper = { id: 'v1', secret: DEVELOPMENT_API_KEY_PEPPER };

let database: TestDatabase;
let app: NestFastifyApplication;
let userId: string;
let organizationId: string;

beforeAll(async () => {
  database = await startTestDatabase();
  configureDatabase({ appUrl: database.appUrl, platformUrl: database.platformUrl });
  app = await createApp({ logLevel: 'silent', platformDomain: PLATFORM });
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  ({ userId } = await seedDevUser({
    email: 'dev@example.com',
    password: 'violet-anchor-mosaic-7142',
    fullName: 'Dev',
  }));
  ({ organizationId } = await seedDemoTenant(userId));
}, 120_000);
afterAll(async () => {
  await app.close();
  await closeDatabase();
  await database.stop();
});

function channels(store: OlympSeedStore, key: string) {
  return app.inject({
    method: 'GET',
    url: '/admin/api/channel',
    headers: { host: `${store.hostLabel}.api.${PLATFORM}`, authorization: `Bearer ${key}` },
  });
}

describe('seedOlympStores', () => {
  it('creates both stores with a working secret key on their environment host', async () => {
    const stores = await seedOlympStores({ userId, organizationId, pepper });
    expect(stores.map((store) => store.slug)).toEqual(OLYMP_STORES.map((store) => store.slug));
    for (const store of stores) {
      expect(store.hostLabel).toBe(`${store.slug}-production.eu-central`);
      expect(store.secretKey).toMatch(/^sk_live_/);
      const answer = await channels(store, store.secretKey);
      expect(answer.statusCode, answer.body).toBe(200);
    }
  }, 60_000);

  it('is idempotent and revokes the previous seed key on a rerun', async () => {
    const first = await seedOlympStores({ userId, organizationId, pepper });
    const second = await seedOlympStores({ userId, organizationId, pepper });
    for (const [index, store] of second.entries()) {
      const previous = first[index];
      if (!previous) throw new Error('The first run seeded fewer stores.');
      expect(store.environmentId).toBe(previous.environmentId);
      expect((await channels(store, previous.secretKey)).statusCode).toBe(401);
      expect((await channels(store, store.secretKey)).statusCode).toBe(200);
    }
  }, 60_000);
});
