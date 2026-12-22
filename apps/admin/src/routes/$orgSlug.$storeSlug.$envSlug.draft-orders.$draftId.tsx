import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { DraftPage, draftQuery } from '../features/orders';

/** F18 §12.6 the draft order editor. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/draft-orders/$draftId')({
  staticData: { title: shellMessages.pages.draftOrdersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'draft_orders:read', shellMessages.pages.draftOrdersTitle),
  loader: ({ context, params }) =>
    context.queryClient.query(draftQuery(context.api, context.environmentId, params.draftId)),
  component: DraftPage,
});
