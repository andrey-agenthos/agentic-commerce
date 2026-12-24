import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { LoyaltyPage, loyaltyMessages, loyaltySearchSchema } from '../features/loyalty';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/loyalty/')({
  validateSearch: loyaltySearchSchema,
  staticData: { title: loyaltyMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'loyalty:read', loyaltyMessages.title),
  component: LoyaltyPage,
});
