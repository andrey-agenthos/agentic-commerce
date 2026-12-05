import { createFileRoute, notFound } from '@tanstack/react-router';
import { OrgShell } from '../app/org-shell';
import { switchTargetsQuery } from '../features/dashboard';

export const Route = createFileRoute('/o/$orgSlug')({
  beforeLoad: async ({ context, params }) => {
    const targets = await context.queryClient.query(switchTargetsQuery(context.api));
    if (!targets.organizations.some((organization) => organization.slug === params.orgSlug)) {
      throw notFound();
    }
  },
  component: OrgShell,
});
