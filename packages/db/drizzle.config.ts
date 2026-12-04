import { existsSync } from 'node:fs';
import { defineConfig } from 'drizzle-kit';

// Local runs read the repo's .env; CI and deploys set DATABASE_URL_OWNER themselves.
if (process.env.DATABASE_URL_OWNER === undefined && existsSync('../../.env')) {
  process.loadEnvFile('../../.env');
}

// Migrations run as commerce_owner only (06 TN-01).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/schema/index.ts',
  out: './migrations',
  dbCredentials: {
    url: process.env.DATABASE_URL_OWNER ?? '',
  },
  strict: true,
  verbose: true,
});
