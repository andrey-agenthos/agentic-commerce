import {
  REVIEW_ADMIN_SORT_VALUES,
  REVIEW_MODERATION_REASON_VALUES,
  REVIEW_REPORT_REASON_VALUES,
  REVIEW_STATUS_VALUES,
} from '@commerce/contracts';
import { z } from 'zod';

export const REVIEW_TABS = ['queue', 'all', 'reports', 'settings'] as const;
export type ReviewTab = (typeof REVIEW_TABS)[number];

const Flag = z.enum(['true', 'false']).optional().catch(undefined);

/** `/reviews`: the tab, the open review and the list filters live in the URL (05 §2). */
export const reviewsSearchSchema = z.object({
  tab: z.enum(REVIEW_TABS).optional().catch(undefined),
  /** The review open in the panel. */
  review: z.string().max(100).optional().catch(undefined),
  status: z.enum(REVIEW_STATUS_VALUES).optional().catch(undefined),
  rating: z.coerce.number().int().min(1).max(5).optional().catch(undefined),
  verified: Flag,
  media: Flag,
  reported: Flag,
  reason: z.enum(REVIEW_MODERATION_REASON_VALUES).optional().catch(undefined),
  report_status: z.enum(['open', 'dismissed', 'upheld']).optional().catch(undefined),
  report_reason: z.enum(REVIEW_REPORT_REASON_VALUES).optional().catch(undefined),
  sort: z.enum(REVIEW_ADMIN_SORT_VALUES).optional().catch(undefined),
  category: z.string().max(100).optional().catch(undefined),
});
export type ReviewsSearch = z.infer<typeof reviewsSearchSchema>;
