import { createFileRoute } from '@tanstack/react-router';
import { RolesPage } from '../features/roles';

export const Route = createFileRoute('/o/$orgSlug/roles')({
  component: RolesPage,
});
