import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  SearchAnalyticsPage,
  searchAnalyticsMessages,
  searchAnalyticsSearchSchema,
} from '../features/search-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/analytics/search')({
  staticData: { title: searchAnalyticsMessages.title },
  validateSearch: searchAnalyticsSearchSchema,
  beforeLoad: ({ context }) =>
    requirePermission(context, 'analytics:read', searchAnalyticsMessages.title),
  component: SearchAnalyticsPage,
});
