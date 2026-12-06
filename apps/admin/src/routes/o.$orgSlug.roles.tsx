import { createFileRoute } from '@tanstack/react-router';
import { requireOrgPermission } from '../app/require-org-permission';
import { orgLayoutMessages } from '../features/organizations';
import { RolesPage } from '../features/roles';

export const Route = createFileRoute('/o/$orgSlug/roles')({
  beforeLoad: ({ context, params }) =>
    requireOrgPermission(context, params.orgSlug, 'org.roles:read', orgLayoutMessages.items.roles),
  component: RolesPage,
});
