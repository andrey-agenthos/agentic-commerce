// F19 §9.4 automations (slices F19.13 and F19.14, part 1): the journey model, its draft and
// publish operations, enrollments and per-step counts. The dashboard says "automation" and "step"
// (03 R-31). Handlers: apps/api/src/journeys.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import {
  ConditionGroupSchema,
  ExitConditionSchema,
  GoalSchema,
  GraphSchema,
  JourneyLayoutSchema,
  TriggerConfigSchema,
} from '../journeys/definition.js';
import { RECIPE_KEYS } from '../journeys/recipes.js';
import { JOURNEY_PROBLEM_CODES } from '../journeys/validate.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const JOURNEY_STATUS_VALUES = ['draft', 'active', 'paused', 'stopped', 'archived'] as const;
export type JourneyStatus = (typeof JOURNEY_STATUS_VALUES)[number];
export const JOURNEY_VERSION_STATUS_VALUES = [
  'draft',
  'published',
  'superseded',
  'archived',
] as const;
export const JOURNEY_TRIGGER_TYPE_VALUES = ['event', 'segment_entered'] as const;
export const JOURNEY_MESSAGE_CLASS_VALUES = ['marketing', 'transactional'] as const;
export const RE_ENTRY_POLICY_VALUES = ['never', 'after_cooldown', 'always'] as const;
export const CONCURRENCY_CONFLICT_VALUES = ['skip', 'restart', 'merge'] as const;
export const ENROLLMENT_STATUS_VALUES = [
  'active',
  'waiting',
  'completed',
  'exited',
  'failed',
] as const;
export type EnrollmentStatus = (typeof ENROLLMENT_STATUS_VALUES)[number];
export const EXIT_REASON_VALUES = [
  'completed',
  'exit_condition',
  'goal_reached',
  'manual',
  'journey_stopped',
  'version_migration',
  'person_deleted',
  'restart',
  'unsubscribed',
  'error',
] as const;
export type ExitReason = (typeof EXIT_REASON_VALUES)[number];
export const PUBLISH_POLICY_VALUES = ['keep', 'exit_all'] as const;
export const STOP_MODE_VALUES = ['let_finish', 'exit_all'] as const;

const Ref = z.string().min(1).max(128);
const Timestamp = z.iso.datetime();
const Name = z.string().trim().min(1).max(120);

const definitionFields = {
  trigger_config: TriggerConfigSchema,
  entry_filter: ConditionGroupSchema.nullable(),
  re_entry_policy: z.enum(RE_ENTRY_POLICY_VALUES),
  /** 1 hour to 1 year; required for `after_cooldown`. */
  re_entry_cooldown_seconds: z.number().int().min(3600).max(31_536_000).nullable(),
  /** A path such as `event.subject.id`; null means one run per person at a time. */
  concurrency_key: z
    .string()
    .regex(/^event(\.[a-z0-9_]+){1,5}$/)
    .nullable(),
  concurrency_conflict: z.enum(CONCURRENCY_CONFLICT_VALUES),
  exit_conditions: z.array(ExitConditionSchema).max(10),
  goal: GoalSchema.nullable(),
  graph: GraphSchema,
};

export const JourneyProblemSchema = z.object({
  code: z.enum(JOURNEY_PROBLEM_CODES),
  severity: z.enum(['error', 'warning']),
  node_id: z.string().nullable(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export const JourneyValidationSchema = z.object({
  errors: z.array(JourneyProblemSchema),
  warnings: z.array(JourneyProblemSchema),
});

export const JourneyVersionSchema = z.object({
  id: z.string(),
  journey_id: z.string(),
  version_number: z.number().int(),
  status: z.enum(JOURNEY_VERSION_STATUS_VALUES),
  ...definitionFields,
  validation: JourneyValidationSchema,
  change_note: z.string().nullable(),
  published_at: Timestamp.nullable(),
  /** Pass it as `expected_version` of `journey.draft_save`. */
  version: z.number().int(),
});
export type JourneyVersion = z.infer<typeof JourneyVersionSchema>;

export const JourneySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  status: z.enum(JOURNEY_STATUS_VALUES),
  trigger_type: z.enum(JOURNEY_TRIGGER_TYPE_VALUES),
  message_class: z.enum(JOURNEY_MESSAGE_CLASS_VALUES),
  transactional_justification: z.string().nullable(),
  priority: z.number().int(),
  default_topic_id: z.string().nullable(),
  /** Set when the automation is one of the ready-made ones (§8.15.0). */
  recipe_key: z.enum(RECIPE_KEYS).nullable(),
  /** Changed in the step editor, so the setup form no longer applies. */
  recipe_detached: z.boolean(),
  /** Customers in it now; `journey.list` fills it in. */
  in_progress: z.number().int().optional(),
  /** What starts it, from the live version or else the draft; `journey.list` fills it in. */
  starts_when: TriggerConfigSchema.optional(),
  /** Why people were not let in, by reason (BR-F19-42). */
  entry_rejections: z.record(z.string(), z.number().int()),
  active_version_number: z.number().int().nullable(),
  has_draft: z.boolean(),
  activated_at: Timestamp.nullable(),
  paused_at: Timestamp.nullable(),
  stopped_at: Timestamp.nullable(),
  archived_at: Timestamp.nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
  version: z.number().int(),
});
export type Journey = z.infer<typeof JourneySchema>;

const settingsFields = {
  description: z.string().max(2000).nullable().optional(),
  message_class: z.enum(JOURNEY_MESSAGE_CLASS_VALUES).optional(),
  transactional_justification: z.string().max(500).nullable().optional(),
  priority: z.number().int().min(0).max(100).optional(),
  default_topic_id: Ref.nullable().optional(),
};

export const journeyList = registry.define({
  name: 'journey.list',
  surface: 'admin',
  kind: 'list',
  title: 'List automations',
  summary:
    'Automations of the environment (F19 §5.10), newest first. `status` narrows the list; archived ones are left out unless asked for.',
  input: listInput({
    status: z.enum(JOURNEY_STATUS_VALUES).optional(),
    trigger_type: z.enum(JOURNEY_TRIGGER_TYPE_VALUES).optional(),
    search: z.string().max(120).optional(),
  }),
  output: listOutput(JourneySchema),
  permissions: ['automations:read'],
});

export const journeyGet = registry.define({
  name: 'journey.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an automation',
  summary: 'One automation (`jrn_…`) with its live version, when one is published.',
  input: z.object({ id: Ref }),
  output: JourneySchema.extend({
    active_version: JourneyVersionSchema.nullable(),
    /** Where the cards stand on the canvas; null when never arranged by hand. */
    layout: JourneyLayoutSchema.nullable(),
  }),
  permissions: ['automations:read'],
});

export const journeyCreate = registry.define({
  name: 'journey.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an automation',
  summary:
    'Creates a draft automation with its trigger step alone. A marketing automation starts with an exit condition on `order.created` (BR-F19-159); `exit_on_order: false` leaves it out.',
  input: z.object({
    name: Name,
    trigger_config: TriggerConfigSchema,
    exit_on_order: z.boolean().default(true),
    ...settingsFields,
  }),
  output: JourneySchema,
  permissions: ['automations:write'],
});

export const journeyUpdate = registry.define({
  name: 'journey.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an automation',
  summary:
    'Changes the name and settings. On an automation that has been published this needs `automations:publish` (BR-F19-166), except when only `layout` (where the canvas cards stand) changes.',
  input: z.object({
    id: Ref,
    name: Name.optional(),
    ...settingsFields,
    layout: JourneyLayoutSchema.nullable().optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: JourneySchema,
  permissions: ['automations:write'],
});

export const journeyDraftGet = registry.define({
  name: 'journey.draft_get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the draft of an automation',
  summary:
    'The unpublished version. When there is none, the live version is returned with `status: published`; `journey.draft_save` then creates the draft.',
  input: z.object({ id: Ref }),
  output: JourneyVersionSchema,
  permissions: ['automations:write'],
});

export const journeyDraftSave = registry.define({
  name: 'journey.draft_save',
  surface: 'admin',
  kind: 'action',
  title: 'Save the draft of an automation',
  summary:
    'Replaces the parts given in the draft and validates it (F19 §8.9). A draft may have problems; publishing may not. Without a draft, one is copied from the live version first. `expected_version` is the draft version last read.',
  input: z.object({
    id: Ref,
    trigger_config: definitionFields.trigger_config.optional(),
    entry_filter: definitionFields.entry_filter.optional(),
    re_entry_policy: definitionFields.re_entry_policy.optional(),
    re_entry_cooldown_seconds: definitionFields.re_entry_cooldown_seconds.optional(),
    concurrency_key: definitionFields.concurrency_key.optional(),
    concurrency_conflict: definitionFields.concurrency_conflict.optional(),
    exit_conditions: definitionFields.exit_conditions.optional(),
    goal: definitionFields.goal.optional(),
    graph: definitionFields.graph.optional(),
    expected_version: ExpectedVersionSchema.optional(),
  }),
  output: JourneyVersionSchema,
  permissions: ['automations:write'],
});

export const journeyValidate = registry.define({
  name: 'journey.validate',
  surface: 'admin',
  kind: 'read_action',
  title: 'Validate an automation',
  summary: 'The problems of the draft (or of the live version when there is no draft).',
  input: z.object({ id: Ref }),
  output: JourneyValidationSchema,
  permissions: ['automations:read'],
});

export const journeyPublish = registry.define({
  name: 'journey.publish',
  surface: 'admin',
  kind: 'action',
  title: 'Publish an automation',
  summary:
    'Makes the draft the live version and turns the automation on. Fails with `JOURNEY_VALIDATION_FAILED` and `details.errors`. `migration_policy: keep` (default) lets people already in it finish on the old version, `exit_all` takes them out (BR-F19-165).',
  input: z.object({
    id: Ref,
    migration_policy: z.enum(PUBLISH_POLICY_VALUES).default('keep'),
    change_note: z.string().max(1000).optional(),
  }),
  output: JourneySchema,
  permissions: ['automations:publish'],
});

const lifecycle = (name: 'journey.pause' | 'journey.resume', title: string, summary: string) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Ref }),
    output: JourneySchema,
    permissions: ['automations:publish'],
  });

export const journeyPause = lifecycle(
  'journey.pause',
  'Pause an automation',
  'Nobody new enters, and people already in it stay where they are; nothing is sent (BR-F19-41).',
);
export const journeyResume = lifecycle(
  'journey.resume',
  'Resume an automation',
  'Turns a paused automation on again; waits that ended while it was paused continue now.',
);

export const journeyStop = registry.define({
  name: 'journey.stop',
  surface: 'admin',
  kind: 'action',
  title: 'Stop an automation',
  summary:
    'Turns the automation off for good. `let_finish` lets people already in it finish, `exit_all` takes them out.',
  input: z.object({ id: Ref, mode: z.enum(STOP_MODE_VALUES) }),
  output: JourneySchema,
  permissions: ['automations:publish'],
});

export const journeyArchive = registry.define({
  name: 'journey.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive an automation',
  summary: 'Hides a draft or stopped automation from the lists.',
  input: z.object({ id: Ref }),
  output: JourneySchema,
  permissions: ['automations:delete'],
});

export const JourneyStepStatsSchema = z.object({
  node_id: z.string(),
  entered: z.number().int(),
  completed: z.number().int(),
  waiting_now: z.number().int(),
  skipped: z.number().int(),
  failed: z.number().int(),
  exited_here: z.number().int(),
});

export const journeyStats = registry.define({
  name: 'journey.stats',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get the counts of an automation',
  summary:
    'How many people entered, are in it now, left and converted, and the counts per step of one version (default: the live one). Test runs are left out.',
  input: z.object({ id: Ref, version_number: z.coerce.number().int().min(1).optional() }),
  output: z.object({
    journey_id: z.string(),
    version_number: z.number().int().nullable(),
    entered: z.number().int(),
    in_progress: z.number().int(),
    completed: z.number().int(),
    exited: z.number().int(),
    failed: z.number().int(),
    converted: z.number().int(),
    exit_reasons: z.record(z.string(), z.number().int()),
    entry_rejections: z.record(z.string(), z.number().int()),
    steps: z.array(JourneyStepStatsSchema),
  }),
  permissions: ['automations:read'],
});

export const EnrollmentSchema = z.object({
  id: z.string(),
  journey_id: z.string(),
  version_number: z.number().int(),
  customer_id: z.string(),
  status: z.enum(ENROLLMENT_STATUS_VALUES),
  current_node_id: z.string().nullable(),
  /** When the current wait ends; null when nothing is scheduled. */
  next_step_at: Timestamp.nullable(),
  entered_at: Timestamp,
  exited_at: Timestamp.nullable(),
  exit_reason: z.enum(EXIT_REASON_VALUES).nullable(),
  converted_at: Timestamp.nullable(),
  messages_sent: z.number().int(),
  step_count: z.number().int(),
});
export type Enrollment = z.infer<typeof EnrollmentSchema>;

export const StepExecutionSchema = z.object({
  node_id: z.string(),
  node_type: z.string(),
  visit_no: z.number().int(),
  status: z.enum(['waiting', 'succeeded', 'skipped', 'failed', 'retry_scheduled']),
  outcome_port: z.string().nullable(),
  skip_reason: z.string().nullable(),
  error_code: z.string().nullable(),
  output: z.record(z.string(), z.unknown()).nullable(),
  started_at: Timestamp,
  finished_at: Timestamp.nullable(),
});

export const enrollmentList = registry.define({
  name: 'enrollment.list',
  surface: 'admin',
  kind: 'list',
  title: 'List the people in an automation',
  summary: 'Enrollments of one automation, newest first.',
  input: listInput({
    journey_id: Ref,
    status: z.enum(ENROLLMENT_STATUS_VALUES).optional(),
    customer_id: Ref.optional(),
    node_id: z.string().max(40).optional(),
  }),
  output: listOutput(EnrollmentSchema),
  permissions: ['automations:read'],
});

export const enrollmentGet = registry.define({
  name: 'enrollment.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get one person’s run through an automation',
  summary: 'The enrollment (`jen_…`) with what happened at every step.',
  input: z.object({ id: Ref }),
  output: EnrollmentSchema.extend({ steps: z.array(StepExecutionSchema) }),
  permissions: ['automations:read'],
});

export const enrollmentExit = registry.define({
  name: 'enrollment.exit',
  surface: 'admin',
  kind: 'action',
  title: 'Take a person out of an automation',
  summary: 'Ends an enrollment that is still running. Nothing more is sent for it.',
  input: z.object({ id: Ref, reason_note: z.string().max(500).optional() }),
  output: EnrollmentSchema,
  permissions: ['automations:manage_enrollments'],
});

// ---------------------------------------------------------------------------------------------
// §9.5 ready-made automations (§8.15.0)

export const RecipeStateSchema = z.object({
  key: z.enum(RECIPE_KEYS),
  /** The automation this recipe was set up as; null: not set up, or stopped. */
  journey: JourneySchema.nullable(),
  /** The last saved answers of the setup form; null when not set up. */
  settings: z.record(z.string(), z.unknown()).nullable(),
  /** The template of each email the automation uses (§8.15.0). */
  templates: z.record(z.string(), z.string()),
});
export type RecipeState = z.infer<typeof RecipeStateSchema>;

export const recipeList = registry.define({
  name: 'recipe.list',
  surface: 'admin',
  kind: 'read_action',
  title: 'List the ready-made automations',
  summary:
    'The four ready-made automations (F19 §8.15.0) with the automation each was set up as, if any.',
  input: z.object({}),
  output: z.object({ items: z.array(RecipeStateSchema) }),
  permissions: ['automations:read'],
});

const recipeSettings = z.record(z.string(), z.unknown());

export const journeyCreateFromRecipe = registry.define({
  name: 'journey.create_from_recipe',
  surface: 'admin',
  kind: 'action',
  title: 'Set up a ready-made automation',
  summary:
    'Creates a draft automation from a recipe with its emails (copied into the environment as templates) and, when a discount is on and no `voucher_id` is given, a discount with personal codes (needs `discounts:write` and `discounts:publish`). *Win back* also saves its audience (`segments:write`). `journey.publish` turns it on. Fails with `RECIPE_SINGLE_INSTANCE`, `RECIPE_SETTINGS_INVALID` or `RECIPE_REQUIREMENT_MISSING` (`details.missing`).',
  input: z.object({ recipe_key: z.enum(RECIPE_KEYS), name: Name, settings: recipeSettings }),
  output: JourneySchema,
  permissions: ['automations:write', 'templates:write'],
});

export const journeyRecipeSettingsUpdate = registry.define({
  name: 'journey.recipe_settings_update',
  surface: 'admin',
  kind: 'action',
  title: 'Change the setup of a ready-made automation',
  summary:
    'Recompiles the draft from new answers of the setup form; emails already edited stay as they are. Publish to apply to a live automation. `JOURNEY_RECIPE_LOCKED` once the steps were changed by hand.',
  input: z.object({ id: Ref, settings: recipeSettings }),
  output: JourneySchema,
  permissions: ['automations:write', 'templates:write'],
});

// ---------------------------------------------------------------------------------------------
// §10.1 events

const journeyEvent = (
  type: string,
  description: string,
  data: z.ZodRawShape,
  sample: Record<string, unknown>,
  subjectType = 'journey',
) =>
  eventRegistry.define({
    type,
    emitterModule: 'F19',
    subjectType,
    description,
    data: z.object({ journey_id: z.string(), ...data }),
    sample: { journey_id: 'jrn_01JA00000000000000000000', ...sample },
    requiredPermission: 'automations:read',
  });

export const journeyVersionPublished = journeyEvent(
  'journey.version.published',
  'A new version of an automation went live.',
  { version_number: z.number().int() },
  { version_number: 2 },
);
export const journeyStatusChanged = journeyEvent(
  'journey.status_changed',
  'An automation was turned on, paused, stopped or archived.',
  { old_status: z.string(), new_status: z.string() },
  { old_status: 'draft', new_status: 'active' },
);
const enrollmentData = {
  enrollment_id: z.string(),
  customer_id: z.string(),
  version_number: z.number().int(),
};
const enrollmentSample = {
  enrollment_id: 'jen_01JA00000000000000000000',
  customer_id: 'cus_01JA00000000000000000000',
  version_number: 1,
};
export const journeyEnrolled = journeyEvent(
  'journey.enrolled',
  'A customer entered an automation.',
  enrollmentData,
  enrollmentSample,
);
export const journeyExited = journeyEvent(
  'journey.exited',
  'A customer left an automation; `exit_reason` says why (`completed` for the end of a path).',
  { ...enrollmentData, exit_reason: z.string() },
  { ...enrollmentSample, exit_reason: 'completed' },
);
export const journeyConverted = journeyEvent(
  'journey.converted',
  'A customer in an automation reached its goal.',
  { ...enrollmentData, order_id: z.string().nullable() },
  { ...enrollmentSample, order_id: null },
);
export const journeyStepFailed = journeyEvent(
  'journey.step.failed',
  'A step of an automation failed after its retries.',
  { enrollment_id: z.string(), node_id: z.string(), error_code: z.string() },
  { enrollment_id: enrollmentSample.enrollment_id, node_id: 'n1', error_code: 'INTERNAL' },
);
