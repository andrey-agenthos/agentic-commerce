import { createFileRoute } from '@tanstack/react-router';
import { SsoPage } from '../features/organizations';

export const Route = createFileRoute('/o/$orgSlug/security/sso')({
  component: SsoPage,
});
