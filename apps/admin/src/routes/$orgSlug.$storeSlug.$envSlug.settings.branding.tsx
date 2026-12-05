import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { BrandingPage, settingsMessages, storeSettingsQuery } from '../features/store-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/branding')({
  staticData: { title: settingsMessages.titles.branding },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'settings:read', settingsMessages.titles.branding),
  loader: ({ context }) =>
    context.queryClient.query(storeSettingsQuery(context.api, context.environmentId)),
  component: BrandingPage,
});
