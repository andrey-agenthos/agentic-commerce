import { createFileRoute } from '@tanstack/react-router';
import { OrgHomePage } from '../app/pages/org-home-page';

export const Route = createFileRoute('/o/$orgSlug/')({
  component: OrgHomePage,
});
