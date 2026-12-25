import { defineMessage } from '../../../shared/i18n';

const m = (key: string, source: string) =>
  defineMessage({ key: `analytics.search.insights.${key}`, source });

/** Search analytics (F22 §12.7). */
export const searchAnalyticsMessages = {
  title: m('title', 'Search insights'),
  period: m('period', 'Period'),
  days: m('days', 'Last {days} days'),
  channel: m('channel', 'Channel'),
  allChannels: m('all_channels', 'All channels'),
  range: m('range', '{from} – {to}'),
  kpi: {
    searches: m('kpi.searches', 'Searches'),
    sessions: m('kpi.sessions', 'Searching sessions'),
    zeroRate: m('kpi.zero_rate', 'Zero-result rate'),
    avgResults: m('kpi.avg_results', 'Results per search'),
    ctr: m('kpi.ctr', 'Click-through rate'),
    previous: m('kpi.previous', 'Previous period: {value}'),
    ctrPending: m('kpi.ctr_pending', 'Counted once result clicks are tracked'),
  },
  tabs: {
    top: m('tab.top', 'Top queries'),
    zero: m('tab.zero', 'Zero results'),
    lowCtr: m('tab.low_ctr', 'Low CTR'),
  },
  column: {
    query: m('column.query', 'Query'),
    searches: m('column.searches', 'Searches'),
    sessions: m('column.sessions', 'Sessions'),
    zeroRate: m('column.zero_rate', 'Zero results'),
    avgResults: m('column.avg_results', 'Avg. results'),
    ctr: m('column.ctr', 'CTR'),
    lastSeen: m('column.last_seen', 'Last searched'),
    actions: m('column.actions', 'Actions'),
  },
  action: {
    add_synonym: m('action.add_synonym', 'Add synonym'),
    add_redirect: m('action.add_redirect', 'Add redirect'),
    create_rule: m('action.create_rule', 'Create rule'),
  },
  notTracked: m('not_tracked', '—'),
  empty: {
    top: m('empty.top', 'No searches in this period.'),
    zero: m('empty.zero', 'Every search in this period found products.'),
    lowCtr: m(
      'empty.low_ctr',
      'Queries with at least 50 searches and a click-through rate under 5 % show here once result clicks are tracked.',
    ),
  },
};
