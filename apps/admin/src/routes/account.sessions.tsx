import { sessionsQueryOptions } from '@commerce/api-client';
import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { SessionsPage } from '../features/account';

const searchSchema = z.object({
  show: z.enum(['active', 'ended']).default('active').catch('active'),
});

export const Route = createFileRoute('/account/sessions')({
  validateSearch: searchSchema,
  loader: ({ context }) => context.queryClient.query(sessionsQueryOptions(context.api)),
  component: SessionsPage,
});
