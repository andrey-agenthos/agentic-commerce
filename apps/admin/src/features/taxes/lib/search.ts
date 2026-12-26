import {
  TAX_EXEMPTION_KINDS,
  TAX_EXEMPTION_REASONS,
  TAX_EXEMPTION_STATUSES,
  TAX_EXEMPTION_SUBJECTS,
} from '@commerce/contracts';
import { z } from 'zod';

export const TAX_TABS = ['classes', 'rates', 'vat', 'exemptions', 'simulator'] as const;
export type TaxTab = (typeof TAX_TABS)[number];

export const EXPIRING_DAYS = ['7', '30', '90'] as const;

/** URL state of the Taxes page: the tab, the filters of the exemptions and the open one. */
export const taxesSearchSchema = z.object({
  tab: z.enum(TAX_TABS).catch('classes'),
  status: z.enum(TAX_EXEMPTION_STATUSES).optional().catch(undefined),
  kind: z.enum(TAX_EXEMPTION_KINDS).optional().catch(undefined),
  reason: z.enum(TAX_EXEMPTION_REASONS).optional().catch(undefined),
  subject: z.enum(TAX_EXEMPTION_SUBJECTS).optional().catch(undefined),
  expiring: z.enum(EXPIRING_DAYS).optional().catch(undefined),
  item: z.string().optional().catch(undefined),
  edit: z.string().optional().catch(undefined),
});
export type TaxesSearch = z.infer<typeof taxesSearchSchema>;
