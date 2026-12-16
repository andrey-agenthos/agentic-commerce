import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  ChannelPricingPage,
  channelPriceRulesQuery,
  channelPricingMessages,
} from '../features/price-lists';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/')({
  staticData: { title: channelPricingMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:read', channelPricingMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(channelPriceRulesQuery(context.api, context.environmentId)),
  component: ChannelPricingPage,
});
