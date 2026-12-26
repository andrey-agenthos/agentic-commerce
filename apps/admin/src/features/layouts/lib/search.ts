import { z } from 'zod';

/** `/layouts`: the filters of the list. */
export const layoutsSearchSchema = z.object({
  storefront: z.string().optional(),
  show: z.enum(['changed', 'attention']).optional().catch(undefined),
});

/** `/layouts/{id}`: the selected section and the language. */
export const layoutSearchSchema = z.object({
  section: z.string().optional(),
  locale: z.string().optional(),
});
