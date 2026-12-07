import { INTEGRATION_CATEGORIES } from '@commerce/contracts';
import { z } from 'zod';

/** URL state of the integrations page (05 §4: filters and tabs live in the URL). */
export const integrationsSearchSchema = z.object({
  tab: z.enum(['catalog', 'connections']).optional(),
  category: z.enum(INTEGRATION_CATEGORIES).optional(),
  region: z.string().max(10).optional(),
  q: z.string().max(200).optional(),
  /** The definition key whose detail sheet is open. */
  definition: z.string().max(64).optional(),
});
export type IntegrationsSearch = z.infer<typeof integrationsSearchSchema>;

export const connectionTabSchema = z.object({
  tab: z.enum(['overview', 'settings', 'credentials', 'logs']).optional(),
});
