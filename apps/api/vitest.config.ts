import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC emits the decorator metadata Nest's dependency injection reads; the default transform does not.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['@commerce/db/testing/global-setup'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
