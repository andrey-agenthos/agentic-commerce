import { reactPreset } from '@commerce/config/eslint/react';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  reactPreset({ tsconfigRootDir: import.meta.dirname, ignores: ['.next/**', 'next-env.d.ts'] }),
  {
    // The page reads the Storefront API over fetch from the server, not through api-client.
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    // The App Router loads pages, layouts and route handlers by their exports.
    files: ['src/app/**/{page,layout,not-found}.tsx'],
    rules: { 'import-x/no-default-export': 'off' },
  },
);
