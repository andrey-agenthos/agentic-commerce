import { createFileRoute } from '@tanstack/react-router';
import { PoliciesPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/security/policies')({
  component: PoliciesPage,
});
