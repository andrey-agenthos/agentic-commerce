// F19 §8.8 the only way into an automation engine (EP-3, 03 R-30). Triggers, operations and jobs
// call this; no type here names a table, a transaction, a queue or an engine, so another engine
// (Temporal) can implement it without changing definitions, operations or screens.

/** An enrollment of one environment. */
export type ExecutionRef = {
  organizationId: string;
  environmentId: string;
  enrollmentId: string;
};

/** Something that happened that a waiting enrollment may care about (MVP: none resumes early). */
export type ExecutionSignal = { type: string; data: Record<string, unknown> };

export type ExitRequest = {
  reason:
    | 'exit_condition'
    | 'goal_reached'
    | 'manual'
    | 'journey_stopped'
    | 'version_migration'
    | 'person_deleted'
    | 'restart';
  detail?: Record<string, unknown>;
};

export interface JourneyExecutor {
  /** Begins to run a recorded enrollment. Calling it again for the same one does nothing. */
  start(execution: ExecutionRef): Promise<void>;
  signal(execution: ExecutionRef, signal: ExecutionSignal): Promise<void>;
  /** Continues an enrollment that stopped because its automation was paused. */
  resume(execution: ExecutionRef): Promise<void>;
  /** Ends a running enrollment; nothing runs or is sent for it afterwards. */
  exit(execution: ExecutionRef, request: ExitRequest): Promise<void>;
}

/** Backoff of a step that failed for a passing reason (F19 §8.8); after the last, it has failed. */
export const RETRY_DELAYS_SECONDS = [60, 300, 1800, 7200, 21_600] as const;
/** Steps one enrollment runs before another gets a turn. */
export const STEPS_PER_TURN = 50;
