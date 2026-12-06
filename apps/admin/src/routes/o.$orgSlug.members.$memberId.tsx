import { createFileRoute } from '@tanstack/react-router';
import { MemberDetailPage } from '../features/members';

export const Route = createFileRoute('/o/$orgSlug/members/$memberId')({
  component: MemberDetailPage,
});
