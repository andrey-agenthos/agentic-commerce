import { PLACEMENT_STATUS_VALUES, PLACEMENT_SURFACE_VALUES } from '@commerce/contracts';
import { z } from 'zod';

/** `/merchandising/placements`: the list filters live in the URL (05 §2). */
export const placementsSearchSchema = z.object({
  surface: z.enum(PLACEMENT_SURFACE_VALUES).optional().catch(undefined),
  status: z.enum(PLACEMENT_STATUS_VALUES).optional().catch(undefined),
});
export type PlacementsSearch = z.infer<typeof placementsSearchSchema>;

/** `/merchandising/placements/new`: start from a built-in key or a copy of a placement. */
export const placementNewSearchSchema = z.object({
  builtin: z
    .string()
    .regex(/^[a-z0-9_]{2,64}$/)
    .optional()
    .catch(undefined),
  copy: z.string().max(100).optional().catch(undefined),
});
export type PlacementNewSearch = z.infer<typeof placementNewSearchSchema>;
