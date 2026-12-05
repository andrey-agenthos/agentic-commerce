import { createFileRoute } from '@tanstack/react-router';
import { AccountNotificationsPage } from '../features/account';

export const Route = createFileRoute('/account/notifications')({
  component: AccountNotificationsPage,
});
