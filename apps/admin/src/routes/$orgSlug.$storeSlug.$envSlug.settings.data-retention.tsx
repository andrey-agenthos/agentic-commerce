import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { RetentionPage, settingsMessages, storeSettingsQuery } from '../features/store-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/data-retention')({
  staticData: { title: settingsMessages.titles.retention },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', settingsMessages.titles.retention),
  loader: ({ context }) =>
    context.queryClient.query(storeSettingsQuery(context.api, context.environmentId)),
  component: RetentionPage,
});
