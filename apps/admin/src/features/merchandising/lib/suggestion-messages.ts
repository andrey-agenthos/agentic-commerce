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
    conflicts: m('source.conflicts', 'Conflicts'),
  },
  type: m('filter.type', 'Type'),
  minScore: m('filter.min_score', 'Score at least'),
  any: m('filter.any', 'Any'),
  sourceCategory: m('filter.source_category', 'Product category'),
  targetCategory: m('filter.target_category', 'Suggested product category'),
  since: m('filter.since', 'Suggested in'),
  sinceDays: m('filter.since.days', '{days, plural, one {The last day} other {The last # days}}'),
  grouped: m('filter.grouped', 'Group by product'),
  keys: m(
    'keys',
    'With a row in focus: J and K move, A approves, R rejects, Space selects, E shows the evidence.',
  ),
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
  approveAll: m('approve_all', 'Approve all {count}'),
  approveAllTitle: m(
    'approve_all.title',
    'Approve {count, plural, one {# suggestion} other {# suggestions}}?',
  ),
  approveAllBody: m(
    'approve_all.body',
    'Every suggestion that matches the tab and the filters goes live, also those not shown yet.',
  ),
  changeType: m('change_type', 'Type of {source} → {target}'),
  typeChanged: m('type_changed', 'The type was changed.'),
  makeAlternative: m('make_alternative', 'Link them as alternatives instead'),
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
  noConflicts: m('no_conflicts', 'No links contradict each other.'),
  conflict: {
    complement_and_alternative: m(
      'conflict.complement_and_alternative',
      'Linked both as a complement and as an alternative',
    ),
    substitute: m('conflict.substitute', 'Customers buy one instead of the other'),
    inverse_rejected: m('conflict.inverse_rejected', 'The link the other way was rejected'),
  },
  stats: {
    source: m('stats.source', '{source}: {share} approved of {count}'),
    held: m(
      'stats.held',
      '{count, plural, one {New links of # category pair wait} other {New links of # category pairs wait}} for review, because most were rejected.',
    ),
  },
  evidence: {
    open: m('evidence.open', 'Evidence'),
    openFor: m('evidence.open_for', 'Evidence for {source} → {target}'),
    title: m('evidence.title', '{source} → {target}'),
    copurchase: m('evidence.copurchase', 'Bought together'),
    copurchaseLine: m(
      'evidence.copurchase.line',
      '{count, plural, one {# order} other {# orders}} with both. {share} of the buyers of the product also took the suggested one, {lift} times what chance would give.',
    ),
    coview: m('evidence.coview', 'Viewed together'),
    cocart: m('evidence.cocart', 'In the cart together'),
    viewThenBuy: m('evidence.view_then_buy', 'Viewed one, bought the other'),
    sessionLine: m(
      'evidence.session.line',
      '{count, plural, one {# visit} other {# visits}} with both, {share} of the visits with the product, {lift} times what chance would give.',
    ),
    classification: m('evidence.classification', 'What the data says'),
    classificationLabel: {
      complement: m('evidence.class.complement', 'They go together'),
      substitute: m('evidence.class.substitute', 'One replaces the other'),
      ambiguous: m('evidence.class.ambiguous', 'Not clear: similar products bought together'),
      noise: m('evidence.class.noise', 'Too little data'),
    },
    rules: m(
      'evidence.rules',
      '{count, plural, one {# relation rule links} other {# relation rules link}} the two.',
    ),
    none: m('evidence.none', 'No orders or visits with both products yet.'),
    failed: m('evidence.failed', 'The evidence could not be loaded.'),
  },
  recompute: m('recompute', 'Recompute co-purchase'),
  recomputeQueued: m('recompute.queued', 'Co-purchase run queued.'),
  recomputeFailed: m(
    'recompute.failed',
    'The run could not be started. One may already be running.',
  ),
} as const;
