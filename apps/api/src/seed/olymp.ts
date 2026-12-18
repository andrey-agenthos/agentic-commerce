import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { closeDatabase, configureDatabase } from '@commerce/db';
import { DEVELOPMENT_API_KEY_PEPPER } from '../config.js';
import { seedDemoTenant, seedDevUser } from './dev-seed.js';
import { seedOlympStores } from './olymp-seed.js';

// `pnpm db:seed:olymp`: the dev user and demo organization of `pnpm db:seed`, plus the Olymp
// Sport stores (olymp-seed.ts). Writes the environment hosts and secret keys as JSON to
// OLYMP_SEED_OUT (default .local/olymp-seed.json at the repository root), where web-shop-app's
// `seed:catalog` reads them. Local databases only.

const appUrl = process.env.DATABASE_URL_APP;
if (!appUrl) throw new Error('DATABASE_URL_APP is not set (copy .env.example to .env).');
const host = new URL(appUrl).hostname;
if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error(`Refusing to seed ${host}: the Olymp seed only runs against a local database.`);
}
const platformUrl = process.env.DATABASE_URL_PLATFORM;
if (!platformUrl) throw new Error('DATABASE_URL_PLATFORM is not set (copy .env.example to .env).');

const out = resolve(
  process.env.OLYMP_SEED_OUT ?? resolve(import.meta.dirname, '../../../../.local/olymp-seed.json'),
);
const platformDomain = (process.env.PLATFORM_DOMAIN ?? 'localhost').toLowerCase();
const port = process.env.API_PORT ?? process.env.PORT ?? '4000';
const scheme = platformDomain === 'localhost' ? 'http' : 'https';

configureDatabase({ appUrl, platformUrl, applicationName: 'seed-olymp' });
try {
  const { userId } = await seedDevUser({
    email: (process.env.SEED_USER_EMAIL ?? 'dev@example.com').trim().toLowerCase(),
    password: process.env.SEED_USER_PASSWORD ?? 'Commerce-dev-2026!',
    fullName: process.env.SEED_USER_NAME ?? 'Dev Staff',
  });
  const tenant = await seedDemoTenant(userId);
  const stores = await seedOlympStores({
    userId,
    organizationId: tenant.organizationId,
    pepper: {
      id: process.env.API_KEY_PEPPER_ID ?? 'v1',
      secret: process.env.API_KEY_PEPPER ?? DEVELOPMENT_API_KEY_PEPPER,
    },
  });
  const result = {
    stores: stores.map((store) => ({
      slug: store.slug,
      api_url: `${scheme}://${store.hostLabel}.api.${platformDomain}${scheme === 'http' ? `:${port}` : ''}`,
      secret_key: store.secretKey,
    })),
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
  console.log(`Olymp stores seeded: ${stores.map((s) => s.slug).join(', ')} → ${out}`);
} finally {
  await closeDatabase();
}
