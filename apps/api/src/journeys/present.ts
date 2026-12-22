import {
  encodePublicId,
  type Enrollment,
  type Journey,
  type JourneyVersion,
} from '@commerce/contracts';
import type { schema } from '@commerce/db';

export type JourneyRow = typeof schema.journey.$inferSelect;
export type VersionRow = typeof schema.journeyVersion.$inferSelect;
export type EnrollmentRow = typeof schema.journeyEnrollment.$inferSelect;
export type StepRow = typeof schema.journeyStepExecution.$inferSelect;

const iso = (date: Date | null) => date?.toISOString() ?? null;

export const presentJourney = (row: JourneyRow, activeNumber: number | null): Journey => ({
  id: encodePublicId('jrn', row.id),
  name: row.name,
  description: row.description,
  status: row.status as Journey['status'],
  trigger_type: row.trigger_type as Journey['trigger_type'],
  message_class: row.message_class as Journey['message_class'],
  transactional_justification: row.transactional_justification,
  priority: row.priority,
  default_topic_id: row.default_topic_id ? encodePublicId('stp', row.default_topic_id) : null,
  recipe_key: row.recipe_key as Journey['recipe_key'],
  recipe_detached: (row.recipe_settings as { detached?: boolean } | null)?.detached === true,
  entry_rejections: row.entry_stats,
  active_version_number: activeNumber,
  has_draft: row.draft_version_id !== null,
  activated_at: iso(row.activated_at),
  paused_at: iso(row.paused_at),
  stopped_at: iso(row.stopped_at),
  archived_at: iso(row.archived_at),
  created_at: row.created_at.toISOString(),
  updated_at: row.updated_at.toISOString(),
  version: row.version,
});

export const presentVersion = (row: VersionRow): JourneyVersion => ({
  id: encodePublicId('jrv', row.id),
  journey_id: encodePublicId('jrn', row.journey_id),
  version_number: row.version_number,
  status: row.status as JourneyVersion['status'],
  trigger_config: row.trigger_config as JourneyVersion['trigger_config'],
  entry_filter: row.entry_filter as JourneyVersion['entry_filter'],
  re_entry_policy: row.re_entry_policy as JourneyVersion['re_entry_policy'],
  re_entry_cooldown_seconds: row.re_entry_cooldown_seconds,
  concurrency_key: row.concurrency_key,
  concurrency_conflict: row.concurrency_conflict as JourneyVersion['concurrency_conflict'],
  exit_conditions: row.exit_conditions as JourneyVersion['exit_conditions'],
  goal: row.goal as JourneyVersion['goal'],
  graph: row.graph as JourneyVersion['graph'],
  validation: row.validation as JourneyVersion['validation'],
  change_note: row.change_note,
  published_at: iso(row.published_at),
  version: row.version,
});

export const presentEnrollment = (row: EnrollmentRow, versionNumber: number): Enrollment => ({
  id: encodePublicId('jen', row.id),
  journey_id: encodePublicId('jrn', row.journey_id),
  version_number: versionNumber,
  customer_id: encodePublicId('cus', row.customer_id),
  status: row.status as Enrollment['status'],
  current_node_id: row.current_node_id,
  next_step_at: iso(row.next_step_at),
  entered_at: row.entered_at.toISOString(),
  exited_at: iso(row.exited_at),
  exit_reason: row.exit_reason as Enrollment['exit_reason'],
  converted_at: iso(row.converted_at),
  messages_sent: row.messages_sent,
  step_count: row.step_count,
});
