import babel from '@rolldown/plugin-babel';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import react, { reactCompilerPreset } from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// A second stack (a demo next to the dev one) runs the dashboard on its own port against its own
// API: ADMIN_PORT and ADMIN_API_URL; the defaults are the dev stack.
const apiUrl = process.env['ADMIN_API_URL'] ?? 'http://localhost:4000';

const MOCKING = ['test/overview-map.test.tsx'];

export default defineConfig({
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
    port: Number(process.env['ADMIN_PORT'] ?? 5173),
    strictPort: true,
    // The API (apps/api) listens on :4000 and picks the surface from the Host header: the
    // organization API is api.{PLATFORM_DOMAIN} (spec F04 9.1), so the proxy sends that host.
    proxy: {
      '/org/api': { target: apiUrl, headers: { host: 'api.localhost' } },
      '/env/api': { target: apiUrl, headers: { host: 'api.localhost' } },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
    css: false,
    // Same as every other package: the 5 s default fails the first, cold-importing test of a file under turbo's default concurrency.
    testTimeout: 30_000,
    // Files reuse the loaded app instead of importing it again. A file that uses `vi.mock` needs
    // fresh modules, so it belongs in `isolated`.
    projects: [
      {
        extends: true,
        test: {
          name: 'shared',
          include: ['test/**/*.test.{ts,tsx}'],
          exclude: MOCKING,
          isolate: false,
        },
      },
      { extends: true, test: { name: 'isolated', include: MOCKING } },
    ],
  },
});
