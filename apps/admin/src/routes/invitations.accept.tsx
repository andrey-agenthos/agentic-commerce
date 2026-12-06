import { createFileRoute } from '@tanstack/react-router';
import { z } from 'zod';
import { AcceptInvitationPage } from '../features/members';

export const Route = createFileRoute('/invitations/accept')({
  validateSearch: z.object({ token: z.string().max(256).optional() }),
  component: AcceptInvitationPage,
});
