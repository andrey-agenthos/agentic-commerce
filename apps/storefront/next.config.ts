import type { NextConfig } from 'next';

// The reference storefront (90 §B5, F27.7). Workspace packages are built to dist first (turbo).
const config: NextConfig = {
  reactStrictMode: true,
};

export default config;
