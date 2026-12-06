import { defineMessage } from '../../shared/i18n';

// F02 §12.16. Namespace `activity` (F26 §5.2).
export const auditMessages = {
  title: defineMessage({ key: 'activity.audit_log.title', source: 'Audit log' }),
  filtersLabel: defineMessage({ key: 'activity.audit_log.filters', source: 'Audit log filters' }),
  range: defineMessage({ key: 'activity.audit_log.range', source: 'Period' }),
  range24h: defineMessage({ key: 'activity.audit_log.range_24h', source: 'Last 24 hours' }),
  range7d: defineMessage({ key: 'activity.audit_log.range_7d', source: 'Last 7 days' }),
  range30d: defineMessage({ key: 'activity.audit_log.range_30d', source: 'Last 30 days' }),
  rangeAll: defineMessage({ key: 'activity.audit_log.range_all', source: 'Whole retention' }),
  category: defineMessage({ key: 'activity.audit_log.category', source: 'Category' }),
  categoryAll: defineMessage({ key: 'activity.audit_log.category_all', source: 'All categories' }),
  categories: {
    mutation: defineMessage({ key: 'activity.audit_log.category_mutation', source: 'Changes' }),
    sensitive_read: defineMessage({
      key: 'activity.audit_log.category_sensitive_read',
      source: 'Sensitive reads',
    }),
    auth: defineMessage({ key: 'activity.audit_log.category_auth', source: 'Sign-ins' }),
    access: defineMessage({ key: 'activity.audit_log.category_access', source: 'Denied access' }),
    system: defineMessage({ key: 'activity.audit_log.category_system', source: 'System' }),
    support: defineMessage({ key: 'activity.audit_log.category_support', source: 'Support' }),
  },
  outcome: defineMessage({ key: 'activity.audit_log.outcome', source: 'Outcome' }),
  outcomeAll: defineMessage({ key: 'activity.audit_log.outcome_all', source: 'Any outcome' }),
  outcomes: {
    success: defineMessage({ key: 'activity.audit_log.outcome_success', source: 'Success' }),
    failure: defineMessage({ key: 'activity.audit_log.outcome_failure', source: 'Failed' }),
    denied: defineMessage({ key: 'activity.audit_log.outcome_denied', source: 'Denied' }),
  },
  operation: defineMessage({ key: 'activity.audit_log.operation', source: 'Operation' }),
  operationHint: defineMessage({
    key: 'activity.audit_log.operation_hint',
    source: 'Operation, or a prefix such as order.',
  }),
  resourceType: defineMessage({ key: 'activity.audit_log.resource_type', source: 'Resource type' }),
  resourceId: defineMessage({ key: 'activity.audit_log.resource_id', source: 'Resource ID' }),
  ip: defineMessage({ key: 'activity.audit_log.ip', source: 'IP address' }),
  environmentScope: defineMessage({
    key: 'activity.audit_log.environment_scope',
    source: 'Environment',
  }),
  environmentAny: defineMessage({
    key: 'activity.audit_log.environment_any',
    source: 'All environments',
  }),
  environmentOrgOnly: defineMessage({
    key: 'activity.audit_log.environment_org_only',
    source: 'Organization-level only',
  }),
  supportOnly: defineMessage({
    key: 'activity.audit_log.support_only',
    source: 'Support sessions only',
  }),
  search: defineMessage({ key: 'activity.audit_log.search', source: 'Search resource or actor' }),
  clearFilters: defineMessage({ key: 'activity.audit_log.clear_filters', source: 'Clear filters' }),

  columns: {
    time: defineMessage({ key: 'activity.audit_log.col_time', source: 'Time' }),
    actor: defineMessage({ key: 'activity.audit_log.col_actor', source: 'Actor' }),
    action: defineMessage({ key: 'activity.audit_log.col_action', source: 'Action' }),
    resource: defineMessage({ key: 'activity.audit_log.col_resource', source: 'Resource' }),
    environment: defineMessage({
      key: 'activity.audit_log.col_environment',
      source: 'Environment',
    }),
    outcome: defineMessage({ key: 'activity.audit_log.col_outcome', source: 'Outcome' }),
    ip: defineMessage({ key: 'activity.audit_log.col_ip', source: 'IP' }),
  },
  tableLabel: defineMessage({ key: 'activity.audit_log.table', source: 'Audit entries' }),
  viaSupport: defineMessage({
    key: 'activity.audit_log.via_support',
    source: 'via Support ({user})',
  }),
  orgLevel: defineMessage({ key: 'activity.audit_log.org_level', source: 'Organization' }),
  empty: defineMessage({
    key: 'activity.audit_log.empty',
    source: 'No activity matches these filters',
  }),
  emptyBody: defineMessage({
    key: 'activity.audit_log.empty_body',
    source: 'Try a wider period or fewer filters.',
  }),
  historyEmpty: defineMessage({
    key: 'activity.audit_log.history_empty',
    source: 'No changes recorded yet.',
  }),
  loadMore: defineMessage({ key: 'activity.audit_log.load_more', source: 'Load more' }),
  loading: defineMessage({ key: 'activity.audit_log.loading', source: 'Loading entries…' }),
  history: defineMessage({ key: 'activity.audit_log.history', source: 'History' }),

  drawer: {
    title: defineMessage({ key: 'activity.audit_log.drawer_title', source: 'Audit entry' }),
    summary: defineMessage({ key: 'activity.audit_log.drawer_summary', source: 'Summary' }),
    raw: defineMessage({ key: 'activity.audit_log.drawer_raw', source: 'Raw JSON' }),
    actor: defineMessage({ key: 'activity.audit_log.drawer_actor', source: 'Actor' }),
    via: defineMessage({ key: 'activity.audit_log.drawer_via', source: 'Through' }),
    session: defineMessage({ key: 'activity.audit_log.drawer_session', source: 'Session' }),
    apiKey: defineMessage({ key: 'activity.audit_log.drawer_api_key', source: 'API key' }),
    app: defineMessage({ key: 'activity.audit_log.drawer_app', source: 'App' }),
    mcp: defineMessage({ key: 'activity.audit_log.drawer_mcp', source: 'MCP session' }),
    requestId: defineMessage({ key: 'activity.audit_log.drawer_request_id', source: 'Request ID' }),
    copyRequestId: defineMessage({
      key: 'activity.audit_log.drawer_copy_request_id',
      source: 'Copy request ID',
    }),
    changes: defineMessage({ key: 'activity.audit_log.drawer_changes', source: 'Changes' }),
    noChanges: defineMessage({
      key: 'activity.audit_log.drawer_no_changes',
      source: 'No field changes were recorded.',
    }),
    field: defineMessage({ key: 'activity.audit_log.drawer_field', source: 'Field' }),
    before: defineMessage({ key: 'activity.audit_log.drawer_before', source: 'Before' }),
    after: defineMessage({ key: 'activity.audit_log.drawer_after', source: 'After' }),
    redacted: defineMessage({ key: 'activity.audit_log.drawer_redacted', source: 'Redacted' }),
    added: defineMessage({ key: 'activity.audit_log.drawer_added', source: 'Added {value}' }),
    removed: defineMessage({ key: 'activity.audit_log.drawer_removed', source: 'Removed {value}' }),
    context: defineMessage({ key: 'activity.audit_log.drawer_context', source: 'Context' }),
    resourceHistory: defineMessage({
      key: 'activity.audit_log.drawer_show_all',
      source: 'Show all changes to this resource',
    }),
    loadFailed: defineMessage({
      key: 'activity.audit_log.drawer_failed',
      source: 'The entry could not be loaded.',
    }),
  },

  exportAction: defineMessage({ key: 'activity.audit_log.export', source: 'Export' }),
  export: {
    title: defineMessage({ key: 'activity.audit_log.export_title', source: 'Export audit log' }),
    format: defineMessage({ key: 'activity.audit_log.export_format', source: 'Format' }),
    csv: defineMessage({ key: 'activity.audit_log.export_csv', source: 'CSV' }),
    jsonl: defineMessage({ key: 'activity.audit_log.export_jsonl', source: 'JSON Lines' }),
    includeChanges: defineMessage({
      key: 'activity.audit_log.export_include_changes',
      source: 'Include field changes',
    }),
    filters: defineMessage({
      key: 'activity.audit_log.export_filters',
      source: 'The export uses the filters on this page.',
    }),
    start: defineMessage({ key: 'activity.audit_log.export_start', source: 'Start export' }),
    queued: defineMessage({
      key: 'activity.audit_log.export_queued',
      source: "We'll email you when the export is ready.",
    }),
    planGate: defineMessage({
      key: 'activity.audit_log.export_plan_gate',
      source: 'Audit log export is not included in your plan.',
    }),
    tooMany: defineMessage({
      key: 'activity.audit_log.export_too_many',
      source: 'Too many entries to export. Narrow the filters.',
    }),
    failed: defineMessage({
      key: 'activity.audit_log.export_failed',
      source: 'The export could not be started.',
    }),
  },
  verifyAction: defineMessage({ key: 'activity.audit_log.verify', source: 'Verify integrity' }),
  verify: {
    title: defineMessage({ key: 'activity.audit_log.verify_title', source: 'Verify integrity' }),
    month: defineMessage({ key: 'activity.audit_log.verify_month', source: 'Month' }),
    run: defineMessage({ key: 'activity.audit_log.verify_run', source: 'Verify' }),
    ok: defineMessage({
      key: 'activity.audit_log.verify_ok',
      source: 'The audit log of {month} is intact ({chains} checked).',
    }),
    broken: defineMessage({
      key: 'activity.audit_log.verify_broken',
      source: 'The audit log of {month} was changed. First broken entry: {id}.',
    }),
    failed: defineMessage({
      key: 'activity.audit_log.verify_failed',
      source: 'The check could not run.',
    }),
  },
} as const;
