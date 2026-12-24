import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { SettingsHubPage, navigationQuery, settingsHubMessages } from '../features/navigation';

/** No permission of its own: it lists only the pages the user may open, like the sidebar. */
export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/')({
  validateSearch: z.object({ q: z.string().optional().catch(undefined) }),
  staticData: { title: settingsHubMessages.title },
  loader: ({ context }) =>
    context.queryClient.query(navigationQuery(context.api, context.environmentId)),
  component: SettingsHubPage,
});
