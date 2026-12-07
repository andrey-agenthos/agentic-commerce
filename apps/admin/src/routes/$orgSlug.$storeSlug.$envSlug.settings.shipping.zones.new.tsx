import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ZONE_TEMPLATES, ZoneCreatePage, shippingMessages } from '../features/shipping';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/shipping/zones/new')({
  validateSearch: (search: Record<string, unknown>) => ({
    template: ZONE_TEMPLATES.find((template) => template === search['template']),
  }),
  staticData: { title: shippingMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'shipping:write', shippingMessages.createTitle),
  component: ZoneCreatePage,
});
