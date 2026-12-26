import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { dataRequestMessages, DataRequestsPage } from '../features/data-requests';
import { listSearchSchema } from '../shared/list';

/** F14 §12.5 the data requests; list state and the open request in the URL (F25 8.2). */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/customers/gdpr-requests')({
  validateSearch: listSearchSchema,
  staticData: { title: dataRequestMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'customers:read', dataRequestMessages.title),
  component: DataRequestsPage,
});
