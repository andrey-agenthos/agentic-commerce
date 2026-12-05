import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { ChannelsPage, channelMessages } from '../features/channels';
import { listSearchSchema } from '../shared/list';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/channels/')({
  validateSearch: listSearchSchema,
  staticData: { title: channelMessages.title },
  beforeLoad: ({ context }) => requirePermission(context, 'channels:read', channelMessages.title),
  component: ChannelsPage,
});
