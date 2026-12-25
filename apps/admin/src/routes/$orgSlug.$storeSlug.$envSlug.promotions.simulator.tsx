import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { SimulatorPage, simulatorMessages, simulatorSearchSchema } from '../features/discounts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/promotions/simulator')({
  validateSearch: simulatorSearchSchema,
  staticData: { title: simulatorMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'discounts:read', simulatorMessages.title),
  component: SimulatorPage,
});
