import { reactPreset } from '@commerce/config/eslint/react';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  reactPreset({ tsconfigRootDir: import.meta.dirname, ignores: ['.next/**', 'next-env.d.ts'] }),
  {
    // The storefront reads the Storefront API through @commerce/sdk-storefront, not api-client.
    files: ['src/**/*.{ts,tsx}'],
    rules: { 'no-restricted-globals': 'off' },
  },
  {
    // The App Router loads pages and layouts by their default export.
    files: ['src/app/**/{page,layout}.tsx'],
    rules: { 'import-x/no-default-export': 'off' },
  },
);
