import { createFileRoute } from '@tanstack/react-router';
import { AccountOrganizationsPage } from '../features/account';

export const Route = createFileRoute('/account/organizations')({
  component: AccountOrganizationsPage,
});
