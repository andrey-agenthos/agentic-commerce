import { PROMOTION_TYPES } from '@commerce/contracts';
import { z } from 'zod';

/** `/promotions/new`: the picked template card, or a type started from scratch (F13 §12.2 step 0). */
export const promotionCreateSearchSchema = z.object({
  template: z.string().max(64).optional(),
  type: z.enum(PROMOTION_TYPES).optional(),
});

/** `/promotions/calendar`: the period shown. */
export const promotionCalendarSearchSchema = z.object({
  view: z.enum(['week', 'month']).optional(),
  /** Any day inside the period, `YYYY-MM-DD`. */
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
