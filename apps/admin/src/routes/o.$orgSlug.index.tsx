import { createFileRoute } from '@tanstack/react-router';
import { OrganizationOverviewPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/')({
  component: OrganizationOverviewPage,
});
