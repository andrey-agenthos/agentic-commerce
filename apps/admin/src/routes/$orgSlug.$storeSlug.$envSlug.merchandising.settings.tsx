import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import { MerchandisingSettingsPage, settingsMessages } from '../features/merchandising';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/merchandising/settings')({
  staticData: { title: settingsMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'merchandising:read', settingsMessages.title),
  component: MerchandisingSettingsPage,
});
