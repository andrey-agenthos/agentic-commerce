import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { GiftCardPage, giftCardMessages, giftCardQuery } from '../features/gift-cards';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/gift-cards/$giftCardId')({
  staticData: { title: giftCardMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'gift_cards:read', giftCardMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(giftCardQuery(context.api, context.environmentId, params.giftCardId)),
  component: GiftCardPage,
});
