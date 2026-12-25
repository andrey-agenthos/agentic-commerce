import { RELATION_TYPE_VALUES } from '@commerce/contracts';
import { z } from 'zod';

export const SUGGESTION_SOURCES = [
  'all',
  'copurchase',
  'coview',
  'rules',
  'ai',
  'conflicts',
] as const;
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number];

/** Suggested in the last N days. */
export const SUGGESTION_AGES = [1, 7, 30] as const;

/** `/merchandising/suggestions`: the source tab and the filters live in the URL (05 §2). */
export const suggestionsSearchSchema = z.object({
  source: z.enum(SUGGESTION_SOURCES).optional().catch(undefined),
  type: z.enum(RELATION_TYPE_VALUES).optional().catch(undefined),
  /** Score at least, 0–1. */
  min_score: z.coerce.number().min(0).max(1).optional().catch(undefined),
  source_category: z.string().max(100).optional().catch(undefined),
  target_category: z.string().max(100).optional().catch(undefined),
  days: z.coerce.number().int().min(1).max(365).optional().catch(undefined),
  /** Rows under their source product. */
  group: z.enum(['product']).optional().catch(undefined),
});
export type SuggestionsSearch = z.infer<typeof suggestionsSearchSchema>;

type Condition = { eq: string | boolean } | { gte: number | string };

/** The `relation.list` filter of a tab: suggested edges of its origin, or every conflict. */
export function suggestionFilter(
  search: SuggestionsSearch,
  now = new Date(),
): Record<string, Condition> {
  const filter: Record<string, Condition> =
    search.source === 'conflicts' ? { conflict: { eq: true } } : { status: { eq: 'suggested' } };
  switch (search.source) {
    case 'copurchase':
    case 'coview':
      filter['origin_detail'] = { eq: search.source };
      break;
    case 'rules':
      filter['origin'] = { eq: 'rule' };
      break;
    case 'ai':
      filter['origin'] = { eq: 'ai' };
      break;
    case 'conflicts':
    case 'all':
    case undefined:
      break;
  }
  if (search.type !== undefined) filter['relation_type'] = { eq: search.type };
  if (search.min_score !== undefined) filter['score'] = { gte: search.min_score };
  if (search.source_category !== undefined) {
    filter['source_category_id'] = { eq: search.source_category };
  }
  if (search.target_category !== undefined) {
    filter['target_category_id'] = { eq: search.target_category };
  }
  if (search.days !== undefined) {
    // From the start of a day, so the filter (a query key) does not change while the page is open.
    const since = new Date(now.getTime() - search.days * 86_400_000);
    since.setHours(0, 0, 0, 0);
    filter['created_at'] = { gte: since.toISOString() };
  }
  return filter;
}
