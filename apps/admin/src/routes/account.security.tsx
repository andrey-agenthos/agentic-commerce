import { meQueryOptions } from '@commerce/api-client';
import { createFileRoute } from '@tanstack/react-router';
import { SecurityPage } from '../features/account';

export const Route = createFileRoute('/account/security')({
  loader: ({ context }) => context.queryClient.query(meQueryOptions(context.api)),
  component: SecurityPage,
});
