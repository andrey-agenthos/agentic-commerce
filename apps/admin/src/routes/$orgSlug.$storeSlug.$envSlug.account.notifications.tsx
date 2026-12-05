import { createFileRoute } from '@tanstack/react-router';
import {
  NotificationsPage,
  staffAlertMessages,
  staffAlertTypesQuery,
  staffPreferencesQuery,
} from '../features/staff-alerts';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/account/notifications')({
  staticData: { title: staffAlertMessages.title },
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.query(staffAlertTypesQuery(context.api, context.environmentId)),
      context.queryClient.query(staffPreferencesQuery(context.api, context.environmentId)),
    ]);
  },
  component: NotificationsPage,
});
