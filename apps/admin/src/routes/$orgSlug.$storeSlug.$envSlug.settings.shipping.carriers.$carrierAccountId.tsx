import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { CarrierPage, carrierMessages, carrierQuery } from '../features/shipping';

export const Route = createFileRoute(
  '/$orgSlug/$storeSlug/$envSlug/settings/shipping/carriers/$carrierAccountId',
)({
  staticData: { title: carrierMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'shipping:read', carrierMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      carrierQuery(context.api, context.environmentId, params.carrierAccountId),
    ),
  component: CarrierPage,
});
