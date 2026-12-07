import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  DiscountSettingsPage,
  discountSettingsMessages,
  discountSettingsQuery,
} from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/discounts')({
  staticData: { title: discountSettingsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:read', discountSettingsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(discountSettingsQuery(context.api, context.environmentId)),
  component: DiscountSettingsPage,
});
