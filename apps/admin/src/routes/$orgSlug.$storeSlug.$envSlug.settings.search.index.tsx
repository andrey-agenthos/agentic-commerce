import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  SearchSettingsPage,
  searchMessages,
  searchSettingsQuery,
  searchSettingsSearchSchema,
} from '../features/search-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/search/')({
  staticData: { title: searchMessages.title },
  validateSearch: searchSettingsSearchSchema,
  loaderDeps: ({ search }) => ({ channel: search.channel ?? null }),
  beforeLoad: ({ context }) =>
    requirePermission(context, 'search_settings:read', searchMessages.title),
  loader: ({ context, deps }) =>
    context.queryClient.query(
      searchSettingsQuery({ ...context.api, environmentId: context.environmentId }, deps.channel),
    ),
  component: SearchSettingsPage,
});
