import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { AcceptOwnershipPage } from '../features/members';

export const Route = createFileRoute('/ownership/accept')({
  validateSearch: z.object({ token: z.string().max(256).optional() }),
  component: AcceptOwnershipPage,
});
