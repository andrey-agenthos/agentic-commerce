import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { GeneralPage, settingsMessages, storeSettingsQuery } from '../features/store-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/general')({
  staticData: { title: settingsMessages.titles.general },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', settingsMessages.titles.general),
  loader: ({ context }) =>
    context.queryClient.query(storeSettingsQuery(context.api, context.environmentId)),
  component: GeneralPage,
});
