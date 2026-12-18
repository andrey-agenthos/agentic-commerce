import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  HostedCheckoutPage,
  hostedCheckoutMessages,
  hostedCheckoutSettingsQuery,
} from '../features/hosted-checkout';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/checkout/hosted')({
  staticData: { title: hostedCheckoutMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'checkouts:read', hostedCheckoutMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(hostedCheckoutSettingsQuery(context.api, context.environmentId)),
  component: HostedCheckoutPage,
});
