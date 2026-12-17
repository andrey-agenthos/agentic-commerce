import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  NotificationSettingsPage,
  notificationMessages,
  notificationSettingsQuery,
} from '../features/notification-settings';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/settings/notifications')({
  staticData: { title: notificationMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'messages:read', notificationMessages.title),
  loader: ({ context }) =>
    context.queryClient.query(notificationSettingsQuery(context.api, context.environmentId)),
  component: NotificationSettingsPage,
});
