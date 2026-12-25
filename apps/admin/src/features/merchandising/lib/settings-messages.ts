import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) => defineMessage({ key: `merch.settings.${key}`, source });

/** F11 §12.8 merchandising settings (F11.18). */
export const settingsMessages = {
  title: m('title', 'Merchandising settings'),
  saved: m('saved', 'Merchandising settings saved.'),
  failed: m('failed', 'The settings could not be saved.'),
  conflict: m(
    'conflict',
    'Someone else saved these settings meanwhile. Reload to see their version.',
  ),
  decimalRange: m('decimal_range', 'Enter a number from {min} to {max}.'),
  sections: {
    weights: m('section.weights', 'Blend weights'),
    copurchase: m('section.copurchase', 'Co-purchase'),
    coview: m('section.coview', 'Co-view'),
    feedback: m('section.feedback', 'Learning from reviews'),
    nudges: m('section.nudges', 'Cart nudges'),
    cache: m('section.cache', 'Recommendation cache'),
    labels: m('section.labels', 'Reason labels'),
  },
  sectionHelp: {
    weights: m(
      'section.weights.help',
      'How much each source counts when a placement blends them, from 0 to 1. A placement step can set its own weight.',
    ),
    copurchase: m(
      'section.copurchase.help',
      'Frequently bought together, mined from orders. Changes apply to the next run.',
    ),
    coview: m(
      'section.coview.help',
      'Products viewed in the same session, mined with co-purchase. Needs storefront tracking.',
    ),
    feedback: m(
      'section.feedback.help',
      'When most suggestions between two categories are rejected, new ones wait for review instead of going live.',
    ),
    nudges: m(
      'section.nudges.help',
      'Products the cart suggests to reach free shipping or a discount threshold.',
    ),
    cache: m(
      'section.cache.help',
      'How long a recommendation answer is reused when its placement sets no time of its own.',
    ),
    labels: m(
      'section.labels.help',
      'The line shown on a recommended product to say why. Empty means the built-in text in the shopper’s language. You can use {color} and {anchor_type}.',
    ),
  },
  weights: {
    manual: m('weight.manual', 'Manual'),
    rule: m('weight.rule', 'Rules'),
    copurchase: m('weight.copurchase', 'Co-purchase'),
    llm: m('weight.llm', 'AI suggestions'),
    embedding_similarity: m('weight.embedding_similarity', 'AI similarity'),
    coview: m('weight.coview', 'Co-view'),
  },
  fields: {
    adaptive_thresholds: m('field.adaptive_thresholds', 'Hold back what is mostly rejected'),
    min_decisions: m('field.min_decisions', 'Decisions needed for a category pair'),
    window_days: m('field.window_days', 'Window'),
    recent_window_days: m('field.recent_window_days', 'Recent window'),
    half_life_days: m('field.half_life_days', 'Half-life'),
    min_pair_orders: m('field.min_pair_orders', 'Minimum orders with the pair'),
    min_confidence: m('field.min_confidence', 'Minimum confidence'),
    min_lift: m('field.min_lift', 'Minimum lift'),
    max_basket_size: m('field.max_basket_size', 'Largest basket counted'),
    merge_customer_orders_hours: m(
      'field.merge_customer_orders_hours',
      'Merge orders of a customer within',
    ),
    top_k: m('field.top_k', 'Products kept per product'),
    auto_status: m('field.auto_status', 'New links'),
    schedule: m('field.schedule', 'Runs'),
    coview_enabled: m('field.coview_enabled', 'Mine co-view'),
    session_gap_minutes: m('field.session_gap_minutes', 'Session ends after'),
    max_views_per_session: m('field.max_views_per_session', 'Largest session counted'),
    min_pair_sessions: m('field.min_pair_sessions', 'Minimum sessions with the pair'),
    nudges_enabled: m('field.nudges_enabled', 'Suggest products that close the gap'),
    filler_price_slack: m('field.filler_price_slack', 'Price up to'),
    max_fillers: m('field.max_fillers', 'Most products suggested'),
    default_cache_ttl_seconds: m('field.default_cache_ttl_seconds', 'Reuse answers for'),
  },
  help: {
    half_life_days: m(
      'help.half_life_days',
      'Older orders count less; 0 counts every order the same.',
    ),
    min_confidence: m(
      'help.min_confidence',
      'Share of orders with the first product that also have the second, 0 to 1.',
    ),
    min_lift: m('help.min_lift', 'How much more often they are bought together than by chance.'),
    merge_customer_orders_hours: m(
      'help.merge_customer_orders_hours',
      'Orders of one customer this close together count as one basket; 0 keeps them apart.',
    ),
    filler_price_slack: m(
      'help.filler_price_slack',
      'Times the missing amount: 1.5 suggests products up to one and a half times what is missing.',
    ),
  },
  options: {
    active: m('option.active', 'Go live at once'),
    suggested: m('option.suggested', 'Wait for review'),
    daily: m('option.daily', 'Every day'),
    weekly: m('option.weekly', 'Every week'),
    manual: m('option.manual', 'Only when started'),
  },
  times: m('unit.times', '×'),
  recompute: m('recompute', 'Run now'),
  recomputeBody: m(
    'recompute.body',
    'Mines co-purchase and co-view again with the saved settings. Save your changes first.',
  ),
  recomputeQueued: m('recompute.queued', 'Co-purchase run queued.'),
  recomputeFailed: m(
    'recompute.failed',
    'The run could not be started. One may already be running.',
  ),
  reason: m('reason', 'Reason'),
  labelFor: m('label_for', '{reason} in {locale}'),
} as const;
