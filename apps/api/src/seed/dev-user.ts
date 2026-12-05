import { closeDatabase, configureDatabase } from '@commerce/db';
import { seedDemoTenant, seedDevUser } from './dev-seed.js';

// Local development only: one verified staff user to sign in with, and a demo organization, store
// and environments for that user (F02.13). Both are idempotent.

const email = (process.env.SEED_USER_EMAIL ?? 'dev@example.com').trim().toLowerCase();
const password = process.env.SEED_USER_PASSWORD ?? 'Commerce-dev-2026!';
const fullName = process.env.SEED_USER_NAME ?? 'Dev Staff';

const appUrl = process.env.DATABASE_URL_APP;
if (!appUrl) throw new Error('DATABASE_URL_APP is not set (copy .env.example to .env).');
const host = new URL(appUrl).hostname;
if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '::1'].includes(host)) {
  throw new Error(`Refusing to seed ${host}: the dev seed only runs against a local database.`);
}

const platformUrl = process.env.DATABASE_URL_PLATFORM;
if (!platformUrl) throw new Error('DATABASE_URL_PLATFORM is not set (copy .env.example to .env).');

configureDatabase({ appUrl, platformUrl, applicationName: 'seed-dev' });
try {
  const { userId, outcome } = await seedDevUser({ email, password, fullName });
  console.log(`Dev user ${outcome}: ${email}`);
  if (!process.env.SEED_USER_PASSWORD) console.log(`Password: ${password}`);
  const tenant = await seedDemoTenant(userId);
  console.log(
    `Demo tenant ${tenant.outcome}: /o/demo, store "webshop", ${String(tenant.environmentIds.length)} environments`,
  );
} finally {
  await closeDatabase();
}
