import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MediaSettingsPage, mediaSettingsMessages, mediaSettingsQuery } from '../features/media';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/media/')({
  staticData: { title: mediaSettingsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'assets:read', mediaSettingsMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(
      mediaSettingsQuery({ ...context.api, environmentId: context.environmentId }),
    ),
  component: MediaSettingsPage,
});
