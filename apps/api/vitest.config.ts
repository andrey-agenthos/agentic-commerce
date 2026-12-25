import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Files that change what the whole process shares: they define operations or events of their own
 * in the global registries, or replace globals. They run with fresh modules; every other file
 * reuses the loaded API, because loading its ~3,800 modules takes 5 s (04 §7.4).
 */
const ISOLATED = [
  'api-keys',
  'gateway',
  'idempotency',
  'lists',
  'mcp',
  'mcp-safety',
  'media-delivery-route',
  'rate-limit',
  'webhooks',
].map((name) => `test/${name}.test.ts`);

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection reads; the default transform does not.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['@commerce/db/testing/global-setup'],
    // Tests read a sitemap right after a change (F21.9 holds its lists for 15 minutes).
    env: { SITEMAP_CACHE_SECONDS: '0' },
    hookTimeout: 120_000,
    testTimeout: 30_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'shared',
          include: ['test/**/*.test.ts'],
          exclude: ISOLATED,
          isolate: false,
        },
      },
      { extends: true, test: { name: 'isolated', include: ISOLATED } },
    ],
  },
});
