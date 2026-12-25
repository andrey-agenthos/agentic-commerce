import type { ApiClientOptions } from '@commerce/api-client';
import { QueryClient } from '@tanstack/react-query';
import {
  RouterProvider,
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
} from '@tanstack/react-router';
import { render } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { AccessProvider } from '../src/shared/access';
import {
  ListPage,
  type ListDefinition,
  type ListPageProps,
  type ListRow,
  type ListSearch,
} from '../src/shared/list';
import { Providers } from '../src/app/providers';
import type { RouterContext } from '../src/app/router-context';
import { sampleOrdersList as ordersList } from './sample-orders-list';

export type Order = ListRow & Record<string, unknown>;

export function order(n: number, extra: Record<string, unknown> = {}): Order {
  return {
    id: `ord_${String(n)}`,
    number: String(1000 + n),
    created_at: '2026-01-05T10:00:00.000Z',
    customer: { name: `Customer ${String(n)}`, email: `c${String(n)}@example.test` },
    channel: { code: 'PL', color: '#123456' },
    total: { amount: '19.99', currency: 'PLN' },
    charge_status: n % 2 === 0 ? 'paid' : 'unpaid',
    fulfillment_status: 'unfulfilled',
    tags: ['vip'],
    metadata: { erp_id: `E${String(n)}` },
    version: 3,
    ...extra,
  };
}

export function page(items: Order[], opts: { next?: string; total?: number } = {}) {
  return {
    items,
    page_info: {
      has_next_page: opts.next !== undefined,
      has_previous_page: false,
      start_cursor: null,
      end_cursor: opts.next ?? null,
    },
    total_count: opts.total ?? items.length,
    total_count_is_estimate: false,
  };
}

export type Harness = {
  urls: URL[];
  opened: string[];
  exported: unknown[];
  searchRef: { current: ListSearch };
};

type Options = {
  definition?: ListDefinition<Order>;
  respond: (url: URL, init?: RequestInit) => { status: number; body: unknown };
  permissions?: string[];
  initialSearch?: ListSearch;
  environmentType?: string;
  props?: Partial<ListPageProps<Order>>;
  /** Wraps the list, for providers such as the channel filter. */
  wrap?: (children: ReactNode) => ReactNode;
};

/** Mounts a `ListPage` against a fake API; the URL state lives in a `useState` like the router's search. */
export function renderList({
  definition = ordersList as unknown as ListDefinition<Order>,
  respond,
  permissions = ['orders:read'],
  initialSearch = {},
  environmentType = 'staging',
  props = {},
  wrap = (children) => children,
}: Options) {
  const harness: Harness = {
    urls: [],
    opened: [],
    exported: [],
    searchRef: { current: initialSearch },
  };
  const fetchFn = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://x');
    harness.urls.push(url);
    const { status, body } = respond(url, init);
    return Promise.resolve(new Response(JSON.stringify(body), { status }));
  };
  const api: ApiClientOptions = { baseUrl: '', fetch: fetchFn };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  function Host() {
    const [search, setSearch] = useState<ListSearch>(initialSearch);
    harness.searchRef.current = search;
    return wrap(
      <AccessProvider permissions={permissions}>
        <ListPage
          definition={definition}
          search={search}
          onSearchChange={(patch) => {
            setSearch((previous) => ({ ...previous, ...patch }));
          }}
          environmentId="env_prod"
          environmentType={environmentType}
          base="/demo/webshop/production"
          formatting={{ locale: 'en', timeZone: 'UTC' }}
          channels={[{ id: 'chn_pl_prod', slug: 'pl', code: 'PL' }]}
          now={Date.parse('2026-01-06T10:00:00.000Z')}
          onOpen={(href) => harness.opened.push(href)}
          onExport={(request) => harness.exported.push(request)}
          {...props}
        />
      </AccessProvider>,
    );
  }
  const root = createRootRouteWithContext<RouterContext>()({ component: Host });
  const router = createRouter({
    routeTree: root,
    context: { queryClient, api },
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const view = render(
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { ...view, ...harness };
}
