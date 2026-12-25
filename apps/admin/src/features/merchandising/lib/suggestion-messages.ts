import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) =>
  defineMessage({ key: `merch.suggestions.${key}`, source });

/** F11 §12.3 suggestions inbox (F11.12 part 1). */
export const suggestionMessages = {
  title: m('title', 'Suggestions'),
  sources: {
    all: m('source.all', 'All suggestions'),
    copurchase: m('source.copurchase', 'Co-purchase'),
    coview: m('source.coview', 'Co-view (alternatives)'),
    rules: m('source.rules', 'Rules (review mode)'),
    ai: m('source.ai', 'AI'),
  },
  type: m('filter.type', 'Type'),
  minScore: m('filter.min_score', 'Score at least'),
  any: m('filter.any', 'Any'),
  column: {
    source: m('column.source', 'Product'),
    target: m('column.target', 'Suggested product'),
    type: m('column.type', 'Type'),
    origin: m('column.origin', 'Origin and score'),
    created: m('column.created', 'Suggested'),
    actions: m('column.actions', 'Actions'),
  },
  select: m('select', 'Select {source} → {target}'),
  selectAll: m('select_all', 'Select all shown'),
  selected: m('selected', '{count} selected'),
  approveSelected: m('approve_selected', 'Approve selected'),
  rejectSelected: m('reject_selected', 'Reject selected'),
  rejectTitle: m(
    'reject.title',
    'Reject {count, plural, one {# suggestion} other {# suggestions}}?',
  ),
  rejectBody: m('reject.body', 'Rejected links are not suggested again by the same source.'),
  approved: m('approved', '{count, plural, one {# link is} other {# links are}} live now.'),
  rejected: m('rejected', '{count, plural, one {# suggestion} other {# suggestions}} rejected.'),
  failed: m('failed', 'The change could not be saved.'),
  loadMore: m('load_more', 'Show more'),
  emptyTitle: m('empty.title', 'No suggestions to review'),
  emptyBody: m(
    'empty.body',
    'Rules in review mode and co-purchase mining put their new links here before they go live.',
  ),
  noMatch: m('no_match', 'No suggestions match these filters.'),
  recompute: m('recompute', 'Recompute co-purchase'),
  recomputeQueued: m('recompute.queued', 'Co-purchase run queued.'),
  recomputeFailed: m(
    'recompute.failed',
    'The run could not be started. One may already be running.',
  ),
} as const;
