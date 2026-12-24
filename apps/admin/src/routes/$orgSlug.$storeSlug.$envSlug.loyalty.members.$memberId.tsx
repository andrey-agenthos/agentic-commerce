import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { LoyaltyMemberPage, loyaltyMemberQuery, loyaltyMessages } from '../features/loyalty';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/loyalty/members/$memberId')({
  staticData: { title: loyaltyMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'loyalty:read', loyaltyMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(
      loyaltyMemberQuery(context.api, context.environmentId, params.memberId),
    ),
  component: LoyaltyMemberPage,
});
