// F19 §9.6 one-time emails (slice F19.19 part 1) and §9.9 results (F19.20 part 1). In code
// `broadcast` and `journey`; on screen "one-time email" and "automation". Handlers:
// apps/api/src/broadcasts and apps/api/src/results.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';
import { MESSAGE_DROP_REASON_VALUES } from './messages.js';
import { registry } from './registry.js';

export const BROADCAST_STATUS_VALUES = [
  'draft',
  'scheduled',
  'sending',
  'paused',
  'sent',
  'cancelled',
  'failed',
] as const;
export type BroadcastStatus = (typeof BROADCAST_STATUS_VALUES)[number];
export const BROADCAST_SEND_MODE_VALUES = ['immediate', 'scheduled'] as const;

const Ref = z.string().min(1).max(100);
const Timestamp = z.iso.datetime();
const Count = z.number().int();
const Name = z.string().trim().min(1).max(120);

const Audience = z.object({
  /** `seg_…`; the customers of any of them. */
  include_segment_ids: z.array(Ref).max(10),
});

/** Money of attributed orders in one currency; amounts of different currencies are never added. */
export const RevenueSchema = z.object({
  currency: z.string(),
  /** Order totals at the time they were counted. */
  gross: z.string(),
  /** After refunds. */
  net: z.string(),
});

export const SkippedSchema = z.object({
  /** A message drop reason, or `expired` (waited more than 24 hours to be sent). */
  reason: z.enum([...MESSAGE_DROP_REASON_VALUES, 'expired']),
  count: Count,
});

export const ResultCountsSchema = z.object({
  /** Everyone the email was meant for (one-time email), or the emails queued (automation). */
  recipients: Count,
  /** Not handled yet: queued, scheduled for sending hours, or being sent. */
  waiting: Count,
  sent: Count,
  delivered: Count,
  /** Opened by a person (automatic opens of mail apps are not counted). */
  opened: Count,
  clicked: Count,
  unsubscribed: Count,
  /** The provider did not take it. */
  failed: Count,
  /** Not sent on purpose; the reasons add up to this. */
  skipped: Count,
  skipped_by_reason: z.array(SkippedSchema),
  /** Orders counted for these emails (cancelled ones are left out). */
  orders: Count,
  revenue: z.array(RevenueSchema),
});
export type ResultCounts = z.infer<typeof ResultCountsSchema>;

/** The rule behind `orders` and `revenue` (BR-F19-110), so a screen can state it. */
export const AttributionRuleSchema = z.object({
  click_window_hours: Count,
  /** 0: opening an email earns nothing. */
  open_window_hours: Count,
});

export const BroadcastSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.enum(BROADCAST_STATUS_VALUES),
  audience: Audience,
  template_id: z.string().nullable(),
  template_version_id: z.string().nullable(),
  sender_identity_id: z.string().nullable(),
  topic_id: z.string().nullable(),
  send_mode: z.enum(BROADCAST_SEND_MODE_VALUES).nullable(),
  send_at: Timestamp.nullable(),
  /** How many the audience held when sending started. */
  recipient_count: Count.nullable(),
  started_at: Timestamp.nullable(),
  completed_at: Timestamp.nullable(),
  cancelled_at: Timestamp.nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
  version: Count,
});
export type Broadcast = z.infer<typeof BroadcastSchema>;

const writable = {
  audience: Audience.optional(),
  template_id: Ref.nullable().optional(),
  sender_identity_id: Ref.nullable().optional(),
  /** `stp_…`; default: the promotions type of email. */
  topic_id: Ref.nullable().optional(),
  send_mode: z.enum(BROADCAST_SEND_MODE_VALUES).nullable().optional(),
  send_at: Timestamp.nullable().optional(),
};

export const broadcastList = registry.define({
  name: 'broadcast.list',
  surface: 'admin',
  kind: 'list',
  title: 'List one-time emails',
  summary:
    'One-time emails, newest first, each with how many were sent and clicked and the orders counted for it.',
  input: listInput({ status: z.enum(BROADCAST_STATUS_VALUES).optional() }),
  output: listOutput(
    BroadcastSchema.extend({
      summary: z.object({
        sent: Count,
        clicked: Count,
        orders: Count,
        revenue: z.array(RevenueSchema),
      }),
    }),
  ),
  permissions: ['messages:read'],
});

export const broadcastGet = registry.define({
  name: 'broadcast.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a one-time email',
  summary: 'One one-time email (`bct_…`).',
  input: z.object({ id: Ref }),
  output: BroadcastSchema,
  permissions: ['messages:read'],
});

export const broadcastCreate = registry.define({
  name: 'broadcast.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a one-time email',
  summary:
    'Creates a draft. Audience, email and time may be filled in later with `broadcast.update`; nothing is sent until `broadcast.schedule` or `broadcast.send_now`.',
  input: z.object({ name: Name, ...writable }),
  output: BroadcastSchema,
  permissions: ['messages:send_broadcast'],
});

export const broadcastUpdate = registry.define({
  name: 'broadcast.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a one-time email',
  summary:
    'Changes a draft, or a scheduled email until 5 minutes before its time (BR-F19-123); a scheduled one is checked and pinned again.',
  input: z.object({
    id: Ref,
    expected_version: ExpectedVersionSchema.optional(),
    name: Name.optional(),
    ...writable,
  }),
  output: BroadcastSchema,
  permissions: ['messages:send_broadcast'],
});

export const broadcastDelete = registry.define({
  name: 'broadcast.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a one-time email',
  summary: 'Removes a draft. An email that was scheduled or sent stays, with its results.',
  input: z.object({ id: Ref }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['messages:send_broadcast'],
});

export const broadcastPreviewAudience = registry.define({
  name: 'broadcast.preview_audience',
  surface: 'admin',
  kind: 'read_action',
  title: 'Check who would receive a one-time email',
  summary:
    'How many customers the audience holds now, how many would receive the email and how many would be skipped, by reason (suppression, consent, message limits, address, sending setup). Nothing is saved or sent; what happens at send time is checked again per customer.',
  input: z.object({
    audience: Audience,
    topic_id: Ref.nullable().optional(),
  }),
  output: z.object({
    count: Count,
    will_receive: Count,
    skipped: Count,
    skipped_by_reason: z.array(SkippedSchema),
  }),
  permissions: ['messages:send_broadcast'],
});

export const broadcastSchedule = registry.define({
  name: 'broadcast.schedule',
  surface: 'admin',
  kind: 'action',
  title: 'Schedule a one-time email',
  summary:
    'Schedules a draft for `send_at` (at least 5 minutes ahead). The email text is pinned now. Refused when there is nothing to send, nobody would receive it or sending is not set up.',
  input: z.object({ id: Ref, send_at: Timestamp.optional() }),
  output: BroadcastSchema,
  permissions: ['messages:send_broadcast'],
});

export const broadcastSendNow = registry.define({
  name: 'broadcast.send_now',
  surface: 'admin',
  kind: 'action',
  title: 'Send a one-time email now',
  summary:
    'Takes the audience and starts sending within seconds, in batches. Each customer gets it at most once. Marketing emails still wait for the sending hours.',
  input: z.object({ id: Ref }),
  output: BroadcastSchema,
  permissions: ['messages:send_broadcast'],
});

const transition = (name: string, title: string, summary: string) =>
  registry.define({
    name,
    surface: 'admin',
    kind: 'action',
    title,
    summary,
    input: z.object({ id: Ref }),
    output: BroadcastSchema,
    permissions: ['messages:send_broadcast'],
  });

export const broadcastUnschedule = transition(
  'broadcast.unschedule',
  'Take a one-time email off the schedule',
  'Back to draft, until 5 minutes before its time.',
);
export const broadcastPause = transition(
  'broadcast.pause',
  'Pause a one-time email',
  'Stops sending. Emails not sent yet wait until `broadcast.resume`.',
);
export const broadcastResume = transition(
  'broadcast.resume',
  'Resume a paused one-time email',
  'Continues where it stopped. Nobody who got the email gets it again.',
);
export const broadcastCancel = transition(
  'broadcast.cancel',
  'Cancel a one-time email',
  'Ends it for good: emails not sent yet are never sent (BR-F19-123).',
);

export const broadcastStats = registry.define({
  name: 'broadcast.stats',
  surface: 'admin',
  kind: 'read_action',
  title: 'Results of a one-time email',
  summary:
    'Sent, delivered, opened, clicked, skipped by reason, and the orders and revenue counted for it by the last-click rule.',
  input: z.object({ id: Ref }),
  output: ResultCountsSchema.extend({
    broadcast_id: z.string(),
    attribution: AttributionRuleSchema,
  }),
  permissions: ['messages:read'],
  http: { method: 'GET' },
});

export const journeyResults = registry.define({
  name: 'journey.results',
  surface: 'admin',
  kind: 'read_action',
  title: 'Results of an automation',
  summary:
    'Emails, clicks, orders and revenue of one automation, in total and per step (all versions, test emails left out). Counts of people per step are in `journey.stats`.',
  input: z.object({ id: Ref }),
  output: z.object({
    journey_id: z.string(),
    attribution: AttributionRuleSchema,
    total: ResultCountsSchema,
    /** In the order of the automation; steps that are no longer in it come last. */
    steps: z.array(
      ResultCountsSchema.extend({ node_id: z.string(), email_name: z.string().nullable() }),
    ),
  }),
  permissions: ['automations:read', 'messages:read'],
  http: { method: 'GET' },
});

export const journeyResultsList = registry.define({
  name: 'journey.results_list',
  surface: 'admin',
  kind: 'read_action',
  title: 'Results of several automations',
  summary:
    'The totals of `journey.results` for up to 100 automations at once, for a list. An automation without emails yet is answered with zeros.',
  input: z.object({ journey_ids: z.array(Ref).min(1).max(100) }),
  output: z.object({
    attribution: AttributionRuleSchema,
    items: z.array(ResultCountsSchema.extend({ journey_id: z.string() })),
  }),
  permissions: ['automations:read', 'messages:read'],
});

// ---------------------------------------------------------------------------------------------
// §10.1

const sampleId = 'bct_2KqX7mQ2nWc9RtYb1KzLpE';

export const broadcastStatusChanged = eventRegistry.define({
  type: 'broadcast.status_changed',
  emitterModule: 'F19',
  subjectType: 'broadcast',
  description: 'A one-time email was scheduled, paused, resumed, cancelled or unscheduled.',
  data: z.object({
    broadcast_id: z.string(),
    old_status: z.enum(BROADCAST_STATUS_VALUES),
    new_status: z.enum(BROADCAST_STATUS_VALUES),
  }),
  sample: { broadcast_id: sampleId, old_status: 'draft', new_status: 'scheduled' },
  requiredPermission: 'messages:read',
});

const Progress = z.object({ broadcast_id: z.string(), recipient_count: z.number().int() });

export const broadcastStarted = eventRegistry.define({
  type: 'broadcast.started',
  emitterModule: 'F19',
  subjectType: 'broadcast',
  description: 'The audience of a one-time email was taken and sending started.',
  data: Progress,
  sample: { broadcast_id: sampleId, recipient_count: 1000 },
  requiredPermission: 'messages:read',
});

export const broadcastCompleted = eventRegistry.define({
  type: 'broadcast.completed',
  emitterModule: 'F19',
  subjectType: 'broadcast',
  description: 'Every email of a one-time email was handled: sent, skipped or failed.',
  data: Progress,
  sample: { broadcast_id: sampleId, recipient_count: 1000 },
  requiredPermission: 'messages:read',
});
