import type { NextConfig } from 'next';

// F30 hosted checkout (04 §2 `apps/hosted-checkout`): a Storefront API client served on the
// checkout host. Every page answers `X-Robots-Tag: noindex` (BR-F30-12) and no third-party
// resource is loaded.
const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
    ]),
};

export default config;
