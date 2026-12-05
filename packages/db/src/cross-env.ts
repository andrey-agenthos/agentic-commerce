/**
 * Every reason a caller may cross environments with `runCrossEnv` (06 TN-07).
 * Adding a key here is a reviewed change: say which job uses it and why it cannot run in one scope.
 * Once a cross-environment job knows which environment a unit of work belongs to, it processes
 * that unit inside `runInScope`.
 */
export const CROSS_ENV_REASONS = {
  outbox_relay:
    'F04.8: the relay claims unsent outbox rows of all environments (FOR UPDATE SKIP LOCKED) and publishes them.',
  event_type_seed:
    'F04.8: the deploy seeds event_type_definition, a global table, from the code declarations.',
  event_partitions:
    'F04.8: the worker adds the next months of domain_event partitions (a schema-level job).',
  idempotency_purge:
    'F04.6: the purge job deletes expired idempotency records of all environments and organizations.',
} as const satisfies Record<string, string>;

export type CrossEnvReason = keyof typeof CROSS_ENV_REASONS;
