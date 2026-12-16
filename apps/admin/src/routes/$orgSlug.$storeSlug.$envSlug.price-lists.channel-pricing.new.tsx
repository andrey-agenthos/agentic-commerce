import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ChannelPriceRuleCreatePage, channelPricingMessages } from '../features/price-lists';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/new',
)({
  staticData: { title: channelPricingMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:write', channelPricingMessages.createTitle),
  component: ChannelPriceRuleCreatePage,
});
