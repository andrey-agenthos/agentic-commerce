import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  ChannelPriceRulePage,
  channelPriceRuleQuery,
  channelPricingMessages,
} from '../features/price-lists';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/$ruleId',
)({
  // The sub-tab is URL state (05 §1 principle 2).
  validateSearch: z.object({ tab: z.enum(['rule', 'locks', 'runs']).optional() }),
  staticData: { title: channelPricingMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'price_lists:read', channelPricingMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      channelPriceRuleQuery(context.api, context.environmentId, params.ruleId),
    ),
  component: ChannelPriceRulePage,
});
