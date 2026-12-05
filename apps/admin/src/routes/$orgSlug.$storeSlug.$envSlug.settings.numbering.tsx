import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { NumberingPage, settingsMessages, storeSettingsQuery } from '../features/store-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/numbering')({
  staticData: { title: settingsMessages.titles.numbering },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', settingsMessages.titles.numbering),
  loader: ({ context }) =>
    context.queryClient.query(storeSettingsQuery(context.api, context.environmentId)),
  component: NumberingPage,
});
