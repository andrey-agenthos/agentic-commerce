import { LOYALTY_MEMBER_STATUS_VALUES } from '@commerce/contracts';
import { z } from 'zod';
import { MEMBER_SORTS } from '../api/queries';
import { SETUP_TEMPLATES, WIZARD_STEPS } from './program-draft';

// URL state of the loyalty screens (05 principle 2): the tab and the §12.3 member filters, and
// the setup wizard's step and template. A value that does not parse is dropped, not an error.

export const LOYALTY_TABS = [
  'overview',
  'members',
  'rules',
  'tiers',
  'rewards',
  'referrals',
  'reports',
  'settings',
] as const;
export type LoyaltyTab = (typeof LOYALTY_TABS)[number];

const Day = z.iso.date();
const optional = <T extends z.ZodType>(schema: T) => schema.optional().catch(undefined);
// The router keeps every search value as the text in the URL (app/search.ts).
const Whole = z.coerce.number().int();
const Flag = z.enum(['true', 'false']).transform((value) => value === 'true');

export const loyaltySearchSchema = z.object({
  tab: optional(z.enum(LOYALTY_TABS)),
  status: optional(z.enum(LOYALTY_MEMBER_STATUS_VALUES)),
  tier: optional(z.string().min(1).max(100)),
  q: optional(z.string().min(1).max(200)),
  min: optional(Whole),
  max: optional(Whole),
  expiring: optional(Whole.min(1).max(365)),
  debt: optional(z.union([z.boolean(), Flag])),
  enrolledFrom: optional(Day),
  enrolledTo: optional(Day),
  activeFrom: optional(Day),
  activeTo: optional(Day),
  sort: optional(z.enum(MEMBER_SORTS)),
});
export type LoyaltySearch = z.infer<typeof loyaltySearchSchema>;

export const setupSearchSchema = z.object({
  step: optional(z.coerce.number().pipe(z.union(WIZARD_STEPS.map((step) => z.literal(step))))),
  template: optional(z.enum(SETUP_TEMPLATES)),
});
