import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { ReturnPage, returnQuery } from '../features/orders';

/** F18 §12.5 the return detail. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/returns/$returnId')({
  staticData: { title: shellMessages.pages.returnsTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'returns:read', shellMessages.pages.returnsTitle),
  loader: ({ context, params }) =>
    context.queryClient.query(returnQuery(context.api, context.environmentId, params.returnId)),
  component: ReturnPage,
});
