import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import { ChannelPage, channelMessages, channelQuery } from '../features/channels';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/channels/$channelId')({
  validateSearch: z.object({
    tab: z.enum(['general', 'markets', 'storefront']).catch('general'),
  }),
  staticData: { title: channelMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'channels:read', channelMessages.title),
  loader: ({ context, params }) =>
    context.queryClient.query(channelQuery(context.api, context.environmentId, params.channelId)),
  component: ChannelPage,
});
