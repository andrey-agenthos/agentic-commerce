import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { LoyaltySetupPage, loyaltyMessages, setupSearchSchema } from '../features/loyalty';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/loyalty/setup')({
  validateSearch: setupSearchSchema,
  staticData: { title: loyaltyMessages.wizard.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'loyalty:write', loyaltyMessages.wizard.title),
  component: LoyaltySetupPage,
});
