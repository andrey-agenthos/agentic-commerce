import { createFileRoute } from '@tanstack/react-router';
import { MembersPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/members/')({
  component: MembersPage,
});
