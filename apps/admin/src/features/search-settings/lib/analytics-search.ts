import { z } from 'zod';

export const ANALYTICS_TABS = ['top', 'zero', 'low_ctr'] as const;
export const ANALYTICS_PERIODS = [7, 30, 90] as const;

/** URL state of `/analytics/search`: the tab, the period in days and the channel. */
export const searchAnalyticsSearchSchema = z.object({
  tab: z.enum(ANALYTICS_TABS).catch('top'),
  days: z.coerce
    .number()
    .refine((value) => (ANALYTICS_PERIODS as readonly number[]).includes(value))
    .optional()
    .catch(undefined),
  channel: z.string().min(1).optional().catch(undefined),
});
export type SearchAnalyticsSearch = z.infer<typeof searchAnalyticsSearchSchema>;
