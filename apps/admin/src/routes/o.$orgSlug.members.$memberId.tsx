import { createFileRoute } from '@tanstack/react-router';
import { MemberDetailPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/members/$memberId')({
  component: MemberDetailPage,
});
