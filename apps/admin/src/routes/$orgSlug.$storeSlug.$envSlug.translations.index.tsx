import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  TranslationsOverviewPage,
  translationCoverageQuery,
  translationMessages,
} from '../features/translations';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/translations/')({
  staticData: { title: translationMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'translations:read', translationMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(translationCoverageQuery(context.api, context.environmentId)),
  component: TranslationsOverviewPage,
});
