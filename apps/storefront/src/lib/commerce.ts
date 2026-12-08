import type { ResolvedLayout } from '@commerce/contracts';
import { createLayoutClient, type LayoutRequest } from '@commerce/sdk-storefront';

// The storefront's connection to the Storefront API (F27 §9.2), configured from the environment:
// COMMERCE_API_URL (the environment's API host), COMMERCE_PUBLISHABLE_KEY, COMMERCE_CHANNEL and
// COMMERCE_LOCALE. Without an API URL every read is null and the pages render their code
// defaults (BR-F27-41), so the storefront builds and runs before it is connected.

export const LAYOUT_CLIENT = 'web';

const apiUrl = process.env['COMMERCE_API_URL'];

const client =
  apiUrl === undefined || apiUrl === ''
    ? null
    : createLayoutClient({
        apiUrl,
        publishableKey: process.env['COMMERCE_PUBLISHABLE_KEY'] ?? '',
        client: LAYOUT_CLIENT,
        onError: (error) => {
          console.error('[layouts] read failed', error);
        },
      });

export function getLayout(request: LayoutRequest): Promise<ResolvedLayout | null> {
  if (client === null) return Promise.resolve(null);
  const channel = process.env['COMMERCE_CHANNEL'];
  const locale = process.env['COMMERCE_LOCALE'];
  return client.getLayout({
    ...request,
    ...(channel === undefined || channel === '' ? {} : { channel }),
    ...(locale === undefined || locale === '' ? {} : { locale }),
  });
}
