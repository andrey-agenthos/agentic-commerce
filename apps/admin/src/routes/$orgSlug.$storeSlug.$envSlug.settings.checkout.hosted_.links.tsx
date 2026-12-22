import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  LinkBuilderPage,
  hostedCheckoutMessages,
  hostedCheckoutSettingsQuery,
} from '../features/hosted-checkout';

/** F30 §12.3 the link builder for cart permalinks. */
export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/checkout/hosted_/links',
)({
  staticData: { title: hostedCheckoutMessages.builder.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'checkouts:read', hostedCheckoutMessages.builder.title),
  loader: ({ context }) =>
    context.queryClient.query(hostedCheckoutSettingsQuery(context.api, context.environmentId)),
  component: LinkBuilderPage,
});
