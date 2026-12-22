import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requireAnyPermission } from '../app/require-permission';
import { CAMPAIGN_TABS, CampaignsPage, campaignsMessages } from '../features/campaigns';
import { technicalDetailsQuery } from '../shared/preferences';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/campaigns/')({
  validateSearch: z.object({ tab: z.enum(CAMPAIGN_TABS).catch('automations') }),
  staticData: { title: campaignsMessages.title },
  beforeLoad: ({ context }) =>
    requireAnyPermission(
      context,
      ['segments:read', 'automations:read', 'messages:read'],
      campaignsMessages.title,
    ),
  loader: ({ context }) =>
    context.queryClient.query(technicalDetailsQuery(context.api, context.environmentId)),
  component: CampaignsPage,
});
