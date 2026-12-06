import { z } from 'zod';

export const INVITATION_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
] as const;

/** The URL state of the members screen (05 §2): tab, filters and search. */
export const membersSearchSchema = z.object({
  tab: z.enum(['members', 'invitations']).optional(),
  q: z.string().max(200).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  mfa: z.enum(['yes', 'no']).optional(),
  outside: z.boolean().optional(),
  invitation_status: z.enum(INVITATION_STATUSES).optional(),
});
export type MembersSearch = z.infer<typeof membersSearchSchema>;
