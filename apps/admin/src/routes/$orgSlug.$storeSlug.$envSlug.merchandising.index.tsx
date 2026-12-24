import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MerchandisingOverviewPage, overviewMessages } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/')({
  staticData: { title: overviewMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', overviewMessages.title),
  component: MerchandisingOverviewPage,
});
