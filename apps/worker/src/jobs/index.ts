import type { ScheduledJob } from '@commerce/events';

const HOUR_MS = 60 * 60 * 1000;

/**
 * Every scheduled job the worker keeps on its clock. A module adds one line here (additive) and
 * starts the processor with `startJobProcessor(name, run, …)` in the process that has its
 * dependencies; the worker only schedules (see `@commerce/events` scheduled-jobs).
 */
export const jobs: ScheduledJob[] = [
  // F02 §7.3, BR-F02-37: expired role assignments and invitations; processed by the API (`MembersModule`).
  { name: 'members.sweep', everyMs: HOUR_MS },
];
