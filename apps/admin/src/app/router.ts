import type { ApiClientOptions } from '@commerce/api-client';
import type { QueryClient } from '@tanstack/react-query';
import { createRouter, type RouterHistory } from '@tanstack/react-router';
import { RouteError } from './errors';
import { NotFoundPage } from './pages/not-found-page';
import { PendingPage } from './pages/pending-page';
import { routeTree } from '../route-tree.gen';
import { parseSearch, stringifySearch } from './search';

type CreateRouterOptions = {
  queryClient: QueryClient;
  api: ApiClientOptions;
  /** Tests pass a memory history. */
  history?: RouterHistory;
};

export function createAppRouter({ queryClient, api, history }: CreateRouterOptions) {
  return createRouter({
    routeTree,
    context: { queryClient, api },
    ...(history ? { history } : {}),
    parseSearch,
    stringifySearch,
    defaultPreload: 'intent',
    // FE-47: every route has a pending and an error state.
    defaultPendingComponent: PendingPage,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: NotFoundPage,
    defaultPendingMs: 0,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
