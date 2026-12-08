import type { LayoutExpansion, ResolvedLayout } from '@commerce/contracts';

// F27 §9.2 from the storefront: `storefront_layout.resolve` over the Storefront API with a
// publishable key. A storefront must never fail a page because of layouts (BR-F27-40, 41): when
// the API cannot be reached the read answers null and the templates render their code defaults.

export type LayoutTarget =
  | { type: 'home' }
  | { type: 'custom'; key: string }
  | {
      type: 'product' | 'category' | 'collection' | 'brand' | 'page';
      id?: string;
      slug?: string;
    };

export type LayoutRequest = {
  target: LayoutTarget;
  channel?: string;
  locale?: string;
  /** From the draft-mode cookie (`createDraftModeRoute`); the read is then never cached. */
  previewToken?: string;
  expand?: readonly LayoutExpansion[];
};

export type LayoutClientOptions = {
  /** e.g. `https://shop-production.api.example.com`; the Storefront API is under `/storefront/api`. */
  apiUrl: string;
  publishableKey: string;
  /** The storefront client key the definitions were pushed for. */
  client: string;
  fetch?: typeof globalThis.fetch;
  /** Called when a read fails; the page still renders its code defaults. */
  onError?: (error: unknown) => void;
  /** Extra `fetch` init, e.g. Next.js `{ next: { tags } }`. */
  init?: (request: LayoutRequest) => RequestInit;
};

export type LayoutClient = {
  getLayout(request: LayoutRequest): Promise<ResolvedLayout | null>;
};

export function layoutQuery(client: string, request: LayoutRequest): URLSearchParams {
  const params = new URLSearchParams({ client, target_type: request.target.type });
  const target = request.target;
  if (target.type === 'custom') params.set('target_key', target.key);
  else if (target.type !== 'home') {
    if (target.id !== undefined) params.set('target_id', target.id);
    else if (target.slug !== undefined) params.set('target_slug', target.slug);
  }
  if (request.channel !== undefined) params.set('channel', request.channel);
  if (request.locale !== undefined) params.set('locale', request.locale);
  if (request.previewToken !== undefined) params.set('preview_token', request.previewToken);
  if (request.expand && request.expand.length > 0) params.set('expand', request.expand.join(','));
  return params;
}

export function createLayoutClient(options: LayoutClientOptions): LayoutClient {
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const base = options.apiUrl.replace(/\/+$/, '');
  return {
    async getLayout(request) {
      const url = `${base}/storefront/api/layout?${layoutQuery(options.client, request).toString()}`;
      try {
        const response = await send(url, {
          ...(options.init?.(request) ?? {}),
          headers: { authorization: `Bearer ${options.publishableKey}` },
          ...(request.previewToken === undefined ? {} : { cache: 'no-store' }),
        });
        if (!response.ok) {
          options.onError?.(new Error(`Layout read failed with ${String(response.status)}`));
          return null;
        }
        const body = (await response.json()) as { layout: ResolvedLayout | null };
        return body.layout;
      } catch (error) {
        options.onError?.(error);
        return null;
      }
    },
  };
}
