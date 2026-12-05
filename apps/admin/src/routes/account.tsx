import { createFileRoute } from '@tanstack/react-router';
import { AccountShell } from '../app/account-shell';

export const Route = createFileRoute('/account')({
  component: AccountShell,
});
