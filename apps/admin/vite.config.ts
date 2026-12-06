import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The root barrel of @commerce/contracts does not export `operations/product-catalog` on this
// branch (the list slice adds the line); until both land, the catalog contracts are read from the
// built file. features/products/api/catalog-contracts.ts is the only importer: delete the alias
// and point it at '@commerce/contracts' after the merge.
const catalogContracts = fileURLToPath(
  new URL('../../packages/contracts/dist/operations/product-catalog.js', import.meta.url),
);

export default defineConfig({
  resolve: { alias: { '@commerce/product-catalog-contracts': catalogContracts } },
  plugins: [
    // Before the React plugin, as the router docs require (FE-73: every route is code-split).
    tanstackRouter({
      target: 'react',
      autoCodeSplitting: true,
      generatedRouteTree: './src/route-tree.gen.ts',
    }),
    react(),
    // FE-70 / 05 §2: the React Compiler memoizes; we write plain code.
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
  ],
  server: {
    port: 5173,
    // The API (apps/api) listens on :4000 and picks the surface from the Host header: the
    // organization API is api.{PLATFORM_DOMAIN} (spec F04 9.1), so the proxy sends that host.
    proxy: {
      '/org/api': { target: 'http://localhost:4000', headers: { host: 'api.localhost' } },
      '/env/api': { target: 'http://localhost:4000', headers: { host: 'api.localhost' } },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['test/**/*.test.{ts,tsx}'],
    setupFiles: ['./test/setup.ts'],
    css: false,
  },
});
