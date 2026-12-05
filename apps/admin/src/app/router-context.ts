import type { ApiClientOptions } from '@commerce/api-client';
import type { QueryClient } from '@tanstack/react-query';
import type { MessageDescriptor } from '../shared/i18n';

/** What every loader and `beforeLoad` receives (FE-03). */
export type RouterContext = {
  queryClient: QueryClient;
  api: ApiClientOptions;
};

declare module '@tanstack/react-router' {
  /** Per-route data: the page title in the browser tab (BR-F25-05). */
  interface StaticDataRouteOption {
    title?: MessageDescriptor;
  }
}
