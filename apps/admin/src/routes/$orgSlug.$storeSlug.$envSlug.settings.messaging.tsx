import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { requirePermission } from '../app/require-permission';
import {
  MessagingSettingsPage,
  channelConfigsQuery,
  messagingMessages,
  senderIdentitiesQuery,
} from '../features/messaging-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/messaging')({
  validateSearch: z.object({
    tab: z.enum(['providers', 'senders']).catch('providers'),
    sender: z.string().max(64).optional().catch(undefined),
  }),
  staticData: { title: messagingMessages.title },
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  beforeLoad: ({ context }) => requirePermission(context, 'messages:read', messagingMessages.title),
  loader: async ({ context, deps }) => {
    await Promise.all([
      context.queryClient.query(channelConfigsQuery(context.api, context.environmentId)),
      deps.tab === 'senders'
        ? context.queryClient.query(senderIdentitiesQuery(context.api, context.environmentId))
        : Promise.resolve(),
    ]);
  },
  component: MessagingSettingsPage,
});
