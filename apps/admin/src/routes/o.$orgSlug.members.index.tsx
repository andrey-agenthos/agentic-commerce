import { createFileRoute } from '@tanstack/react-router';
import { requireOrgPermission } from '../app/require-org-permission';
import { orgLayoutMessages } from '../features/organizations';
import { MembersPage, membersSearchSchema } from '../features/members';

export const Route = createFileRoute('/o/$orgSlug/members/')({
  validateSearch: membersSearchSchema,
  beforeLoad: ({ context, params }) =>
    requireOrgPermission(
      context,
      params.orgSlug,
      'org.members:read',
      orgLayoutMessages.items.members,
    ),
  component: MembersPage,
});
