import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { SignInPage } from '../features/auth';

/** Only same-site paths: a sign-in link must never bounce the user to another origin. */
const searchSchema = z.object({
  redirect: z
    .string()
    .refine((value) => value.startsWith('/') && !value.startsWith('//'))
    .optional()
    .catch(undefined),
});

export const Route = createFileRoute('/sign-in')({
  validateSearch: searchSchema,
  component: SignInRoute,
});

function SignInRoute() {
  const { api } = Route.useRouteContext();
  const { redirect } = Route.useSearch();
  return <SignInPage api={api} redirectTo={redirect} />;
}
