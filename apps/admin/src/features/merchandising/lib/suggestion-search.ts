import { RELATION_TYPE_VALUES } from '@commerce/contracts';
import { z } from 'zod';

export const SUGGESTION_SOURCES = ['all', 'copurchase', 'coview', 'rules', 'ai'] as const;
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number];

/** `/merchandising/suggestions`: the source tab and the filters live in the URL (05 §2). */
export const suggestionsSearchSchema = z.object({
  source: z.enum(SUGGESTION_SOURCES).optional().catch(undefined),
  type: z.enum(RELATION_TYPE_VALUES).optional().catch(undefined),
  /** Score at least, 0–1. */
  min_score: z.coerce.number().min(0).max(1).optional().catch(undefined),
});
export type SuggestionsSearch = z.infer<typeof suggestionsSearchSchema>;

type Condition = { eq: string } | { gte: number };

/** The `relation.list` filter of a tab: suggested edges of its origin. */
export function suggestionFilter(search: SuggestionsSearch): Record<string, Condition> {
  const filter: Record<string, Condition> = { status: { eq: 'suggested' } };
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
    case 'all':
    case undefined:
      break;
  }
  if (search.type !== undefined) filter['relation_type'] = { eq: search.type };
  if (search.min_score !== undefined) filter['score'] = { gte: search.min_score };
  return filter;
}
