import { Clock, GitFork, Mail, Ticket } from 'lucide-react';

/** The icon tile tells the type of a step; the cards stay monochrome (design README §6). */
export const STEP_ICONS = {
  send_email: Mail,
  delay: Clock,
  condition: GitFork,
  issue_coupon: Ticket,
} as const;
