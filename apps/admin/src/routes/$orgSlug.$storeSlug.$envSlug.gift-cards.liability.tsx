import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { GiftCardLiabilityPage, giftCardMessages } from '../features/gift-cards';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/gift-cards/liability')({
  staticData: { title: giftCardMessages.liability.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'analytics:read', giftCardMessages.liability.title),
  component: GiftCardLiabilityPage,
});
