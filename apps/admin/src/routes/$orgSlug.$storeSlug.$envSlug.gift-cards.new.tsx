import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { GiftCardIssuePage, giftCardMessages } from '../features/gift-cards';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/gift-cards/new')({
  staticData: { title: giftCardMessages.create.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'gift_cards:write', giftCardMessages.title),
  component: GiftCardIssuePage,
});
