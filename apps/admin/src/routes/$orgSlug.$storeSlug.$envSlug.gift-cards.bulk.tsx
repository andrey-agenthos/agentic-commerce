import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { GiftCardBulkPage, giftCardMessages } from '../features/gift-cards';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/gift-cards/bulk')({
  staticData: { title: giftCardMessages.bulkIssue.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'gift_cards:export', giftCardMessages.title),
  component: GiftCardBulkPage,
});
