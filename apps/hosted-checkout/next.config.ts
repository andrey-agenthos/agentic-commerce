import type { NextConfig } from 'next';

// F30 hosted checkout (04 §2 `apps/hosted-checkout`): a Storefront API client served on the
// checkout host. Every page answers `X-Robots-Tag: noindex` (BR-F30-12) and no third-party
// resource is loaded. §14 headers here; the nonce-based CSP comes from src/proxy.ts.
const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  headers: () =>
    Promise.resolve([
      {
        source: '/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), payment=(self)',
          },
        ],
      },
    ]),
};

export default config;
