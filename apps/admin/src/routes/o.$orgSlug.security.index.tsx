import { createFileRoute, redirect } from '@tanstack/react-router';

export const Route = createFileRoute('/o/$orgSlug/security/')({
  beforeLoad: ({ params }) => {
    // The security section opens on SSO & domains.
    throw redirect({ to: '/o/$orgSlug/security/sso', params });
  },
});
