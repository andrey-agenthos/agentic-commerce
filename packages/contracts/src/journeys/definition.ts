// F19 §8.6–8.7 journey definitions (slice F19.13 part 1): the trigger, condition, exit, goal and
// graph schemas of the campaigns MVP (§1.4). Pure data: no database, no clock. The strict form
// below is the only stored form of a rule (BR-F19-158).
import { z } from 'zod';

/** §1.4: the events an MVP automation can start from. */
export const JOURNEY_TRIGGER_EVENTS = [
  'checkout.abandoned',
  'messaging.consent.changed',
  'order.fulfillment.delivered',
  'order.created',
  'order.paid',
] as const;
export type JourneyTriggerEvent = (typeof JOURNEY_TRIGGER_EVENTS)[number];

/** Events an exit condition can listen to (§8.6.5). */
export const JOURNEY_EXIT_EVENTS = [
  'order.created',
  'order.paid',
  'order.cancelled',
  'order.return.received',
  'checkout.completed',
  'messaging.consent.changed',
] as const;

/** Events a goal can count (§8.6.6). */
export const JOURNEY_GOAL_EVENTS = ['order.created', 'order.paid'] as const;

/** Node types of the MVP; the rest of §8.7.3 comes with the slices that build them. */
export const JOURNEY_NODE_TYPES = [
  'trigger',
  'send_email',
  'delay',
  'condition',
  'issue_coupon',
] as const;
export type JourneyNodeType = (typeof JOURNEY_NODE_TYPES)[number];

export const JOURNEY_NODE_PORTS: Record<JourneyNodeType, readonly string[]> = {
  trigger: ['next'],
  send_email: ['next', 'not_sent'],
  delay: ['next'],
  condition: ['true', 'false'],
  issue_coupon: ['next', 'failure', 'limited'],
};

export const PROPERTY_OPERATORS = [
  'eq',
  'neq',
  'in',
  'not_in',
  'gt',
  'gte',
  'lt',
  'lte',
  'is_set',
  'is_not_set',
] as const;

const Scalar = z.union([z.string().max(500), z.number(), z.boolean()]);

/** A filter on a property of the event: `value_ref` reads the trigger (`trigger.subject.id`). */
export const PropertyFilterSchema = z
  .object({
    property: z.string().regex(/^[a-z0-9_]+(\.[a-z0-9_]+){0,5}$/),
    operator: z.enum(PROPERTY_OPERATORS),
    value: z.union([Scalar, z.array(Scalar).max(1000)]).optional(),
    value_ref: z
      .string()
      .regex(/^trigger\.(subject\.id|data(\.[a-z0-9_]+){1,5})$/)
      .optional(),
  })
  .strict();
export type PropertyFilter = z.infer<typeof PropertyFilterSchema>;

const Where = z.array(PropertyFilterSchema).max(20);
const Duration = z
  .object({
    amount: z.number().int().min(1).max(100_000),
    unit: z.enum(['minute', 'hour', 'day', 'week']),
  })
  .strict();
export type Duration = z.infer<typeof Duration>;

const UNIT_SECONDS = { minute: 60, hour: 3600, day: 86_400, week: 604_800 } as const;
export const durationSeconds = (duration: Duration): number =>
  duration.amount * UNIT_SECONDS[duration.unit];

/** §8.6.1. */
export const TriggerConfigSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('event'),
      event: z.string().min(1).max(100),
      where: Where.default([]),
      channel_ids: z.array(z.string().max(64)).max(100).default([]),
    })
    .strict(),
  z
    .object({
      type: z.literal('segment_entered'),
      segment_id: z.string().min(1).max(64),
      include_current_members: z.boolean().default(false),
    })
    .strict(),
]);
export type TriggerConfig = z.infer<typeof TriggerConfigSchema>;

/** A leaf of the segment grammar (§8.4.1); F19.5 validates the fields of each type. */
export type ConditionLeaf = { type: string } & Record<string, unknown>;
export type ConditionGroup = {
  type: 'group';
  op: 'and' | 'or';
  negate?: boolean | undefined;
  conditions: (ConditionGroup | ConditionLeaf)[];
};

export const ConditionGroupSchema: z.ZodType<ConditionGroup> = z.lazy(() =>
  z
    .object({
      type: z.literal('group'),
      op: z.enum(['and', 'or']),
      negate: z.boolean().optional(),
      conditions: z
        .array(
          z.union([
            ConditionGroupSchema,
            z.looseObject({ type: z.string().min(1).max(40) }).refine((v) => v.type !== 'group'),
          ]),
        )
        .min(1)
        .max(50),
    })
    .strict(),
);

/** `context` leaves (§8.7.3 `condition`): a value of the trigger's subject, not of the person. */
export const ContextConditionSchema = z
  .object({
    type: z.literal('context'),
    path: z.string().regex(/^(checkout|order|trigger)(\.[a-z0-9_]+){1,5}$/),
    operator: z.enum(PROPERTY_OPERATORS),
    value: z.union([Scalar, z.array(Scalar).max(1000)]).optional(),
  })
  .strict();
export type ContextCondition = z.infer<typeof ContextConditionSchema>;

/** §8.6.5 (MVP: events). */
export const ExitConditionSchema = z
  .object({
    type: z.literal('event'),
    event: z.string().min(1).max(100),
    where: Where.default([]),
  })
  .strict();
export type ExitCondition = z.infer<typeof ExitConditionSchema>;

/** §8.6.6 (MVP: events). */
export const GoalSchema = z
  .object({
    type: z.literal('event'),
    event: z.string().min(1).max(100),
    where: Where.default([]),
    window: Duration,
    exit_on_conversion: z.boolean().default(true),
    count_revenue: z.boolean().default(true),
  })
  .strict();
export type Goal = z.infer<typeof GoalSchema>;

export const SendEmailConfigSchema = z
  .object({
    template_id: z.string().min(1).max(64),
    topic_id: z.string().min(1).max(64).optional(),
    sender_identity_id: z.string().min(1).max(64).optional(),
    track_opens: z.boolean().optional(),
    track_clicks: z.boolean().optional(),
  })
  .strict();
export type SendEmailConfig = z.infer<typeof SendEmailConfigSchema>;

export const DelayConfigSchema = z
  .object({ mode: z.literal('duration'), duration: Duration })
  .strict();
export type DelayConfig = z.infer<typeof DelayConfigSchema>;

export const ConditionConfigSchema = z.object({ conditions: ConditionGroupSchema }).strict();
export type ConditionConfig = z.infer<typeof ConditionConfigSchema>;

export const IssueCouponConfigSchema = z
  .object({
    voucher_id: z.string().min(1).max(64),
    validity_days: z.number().int().min(1).max(730),
    min_days_between_codes: z.number().int().min(1).max(730).optional(),
  })
  .strict();
export type IssueCouponConfig = z.infer<typeof IssueCouponConfigSchema>;

export const NODE_CONFIG_SCHEMAS = {
  trigger: z.object({}).strict(),
  send_email: SendEmailConfigSchema,
  delay: DelayConfigSchema,
  condition: ConditionConfigSchema,
  issue_coupon: IssueCouponConfigSchema,
} as const;

const NodeId = z.string().regex(/^[a-z0-9_]{1,40}$/);
const Position = z.object({ x: z.number(), y: z.number() }).strict();

/** §5.10 `journey.layout`: where the cards stand on the canvas, by node id. Drawing only. */
export const JourneyLayoutSchema = z
  .record(NodeId, Position)
  .refine((layout) => Object.keys(layout).length <= 200, { error: 'At most 200 cards.' });
export type JourneyLayout = z.infer<typeof JourneyLayoutSchema>;

/** §8.7.1. Node types and configs are checked by the validator, so a draft can be unfinished. */
export const GraphSchema = z
  .object({
    schema_version: z.literal(1),
    nodes: z
      .array(
        z
          .object({
            id: z.string().regex(/^[a-z0-9_]{1,40}$/),
            key: z
              .string()
              .regex(/^[a-z][a-z0-9_]{0,39}$/)
              .optional(),
            type: z.string().min(1).max(40),
            name: z.string().max(200).optional(),
            position: z.object({ x: z.number(), y: z.number() }).optional(),
            config: z.record(z.string(), z.unknown()).default({}),
          })
          .strict(),
      )
      .max(200),
    edges: z
      .array(
        z
          .object({
            id: z.string().max(60).optional(),
            from: z.string().max(40),
            port: z.string().max(40),
            to: z.string().max(40),
          })
          .strict(),
      )
      .max(400),
    notes: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
  })
  .strict()
  .refine((graph) => JSON.stringify(graph).length <= 512 * 1024, { error: 'At most 512 KB.' });
export type JourneyGraph = z.infer<typeof GraphSchema>;
export type JourneyNode = JourneyGraph['nodes'][number];

/** The graph of a new journey: the trigger node alone. */
export const emptyGraph = (): JourneyGraph => ({
  schema_version: 1,
  nodes: [{ id: 'start', type: 'trigger', config: {} }],
  edges: [],
});

/** The key a node's output is read under in Liquid (`coupons.<key>`). */
export const nodeKey = (node: JourneyNode): string => node.key ?? node.id;
