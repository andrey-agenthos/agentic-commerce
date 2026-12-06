import { meQueryOptions } from '@commerce/api-client';
import { createFileRoute } from '@tanstack/react-router';
import { ProfilePage } from '../features/account';

export const Route = createFileRoute('/account/profile')({
  loader: ({ context }) => context.queryClient.query(meQueryOptions(context.api)),
  component: ProfilePage,
});
