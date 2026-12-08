import { reactPreset } from '@commerce/config/eslint/react';
import { defineConfig } from 'eslint/config';

export default defineConfig(reactPreset({ tsconfigRootDir: import.meta.dirname }), {
  // The SDK is the storefront's network layer (no TanStack Query), so it calls fetch itself.
  files: ['src/**/*.{ts,tsx}'],
  rules: { 'no-restricted-globals': 'off' },
});
