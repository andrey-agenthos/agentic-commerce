import { createFileRoute } from '@tanstack/react-router';
import { shellMessages } from '../app/messages';
import { requirePermission } from '../app/require-permission';
import { DraftNewPage } from '../features/orders';

/** F18 §12.6 a new draft order: choose the channel. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/draft-orders/new')({
  staticData: { title: shellMessages.pages.draftOrdersTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'draft_orders:write', shellMessages.pages.draftOrdersTitle),
  component: DraftNewPage,
});
