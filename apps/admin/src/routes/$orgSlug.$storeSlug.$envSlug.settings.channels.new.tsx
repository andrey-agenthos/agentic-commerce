import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ChannelCreatePage, channelMessages } from '../features/channels';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/channels/new')({
  staticData: { title: channelMessages.createTitle },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'channels:write', channelMessages.createTitle),
  component: ChannelCreatePage,
});
