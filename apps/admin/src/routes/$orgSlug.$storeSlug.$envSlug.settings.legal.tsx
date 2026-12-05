import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { LegalPage, settingsMessages, storeSettingsQuery } from '../features/store-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/legal')({
  staticData: { title: settingsMessages.titles.legal },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', settingsMessages.titles.legal),
  loader: ({ context }) =>
    context.queryClient.query(storeSettingsQuery(context.api, context.environmentId)),
  component: LegalPage,
});
