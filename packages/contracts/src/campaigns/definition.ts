// F19 §8.4 segment definition grammar (slice F19.5 part 1). This is the only stored form of an
// audience rule (BR-F19-158); the dashboard's sentences are derived from it (§8.20). The campaigns
// MVP compiles one root group with "all" or "any" and, inside it, single conditions or one group
// of single conditions (a sentence such as "ordered before, but not lately" is such a pair).
import { z } from 'zod';

const Money = z.object({
  amount: z.string().regex(/^\d{1,12}(\.\d{1,2})?$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type AudienceMoney = z.infer<typeof Money>;

const Days = z.object({
  amount: z.number().int().min(1).max(3650),
  unit: z.enum(['day', 'week', 'month']),
});
export type AudienceDays = z.infer<typeof Days>;

const Window = z.union([
  z.object({ type: z.literal('relative'), last: Days }),
  z.object({ type: z.literal('ever') }),
]);
export type AudienceWindow = z.infer<typeof Window>;

const Count = z.object({
  operator: z.enum(['eq', 'gte']),
  value: z.number().int().min(0).max(1_000_000),
});

const Ids = z.array(z.string().min(1).max(100)).min(1).max(100);

export const OrderAggregateConditionSchema = z.object({
  type: z.literal('order_aggregate'),
  metric: z.enum([
    'orders_count',
    'total_spent',
    'aov',
    'first_order_at',
    'last_order_at',
    'days_since_last_order',
  ]),
  operator: z.enum(['eq', 'gt', 'gte', 'lt', 'lte', 'within_last', 'not_within_last']),
  value: z.union([z.number().min(0), Money, Days]),
});

export const ProductAffinityConditionSchema = z.object({
  type: z.literal('product_affinity'),
  action: z.literal('purchased'),
  target: z.object({
    kind: z.enum(['product', 'variant', 'category']),
    ids: Ids,
    include_descendants: z.boolean().optional(),
  }),
  count: Count.optional(),
  window: Window.optional(),
});

export const AttributeConditionSchema = z.object({
  type: z.literal('attribute'),
  attribute: z.enum(['customer.created_at', 'customer.locale', 'custom.tags']),
  operator: z.enum(['within_last', 'not_within_last', 'in', 'not_in', 'contains_any']),
  value: z.union([Days, z.array(z.string().min(1).max(100)).min(1).max(100)]),
});

export const GeographyConditionSchema = z.object({
  type: z.literal('geography'),
  source: z.enum(['default_shipping_address', 'default_billing_address']),
  field: z.enum(['country', 'country_area', 'city', 'postal_code']),
  operator: z.enum(['in', 'not_in', 'starts_with']),
  value: z.array(z.string().min(1).max(100)).min(1).max(100),
});

export const CustomerGroupConditionSchema = z.object({
  type: z.literal('customer_group'),
  operator: z.enum(['in', 'not_in']),
  value: Ids,
});

export const ConsentConditionSchema = z.object({
  type: z.literal('consent'),
  channel: z.literal('email'),
  topic_key: z.string().max(64).optional(),
  status: z.enum(['subscribed', 'unsubscribed', 'pending_confirmation', 'reachable']),
});

export const MessageActivityConditionSchema = z.object({
  type: z.literal('message_activity'),
  action: z.enum(['received', 'opened_human', 'clicked', 'bounced', 'unsubscribed']),
  performed: z.boolean(),
  source: z.object({ channel: z.literal('email') }).optional(),
  window: Window,
});

/** Read from what started the automation, so only a check step can use it, never an audience. */
export const ContextConditionSchema = z.object({
  type: z.literal('context'),
  field: z.literal('checkout.total'),
  operator: z.literal('gte'),
  value: Money,
});

export const AudienceLeafSchema = z.discriminatedUnion('type', [
  OrderAggregateConditionSchema,
  ProductAffinityConditionSchema,
  AttributeConditionSchema,
  GeographyConditionSchema,
  CustomerGroupConditionSchema,
  ConsentConditionSchema,
  MessageActivityConditionSchema,
  ContextConditionSchema,
]);
export type AudienceLeaf = z.infer<typeof AudienceLeafSchema>;

export const AudienceGroupSchema = z.object({
  type: z.literal('group'),
  op: z.enum(['and', 'or']),
  conditions: z.array(AudienceLeafSchema).min(1).max(20),
});
export type AudienceGroup = z.infer<typeof AudienceGroupSchema>;

export const AudienceNodeSchema = z.union([AudienceGroupSchema, AudienceLeafSchema]);
export type AudienceNode = z.infer<typeof AudienceNodeSchema>;

/** BR-F19-20: at most 50 single conditions. */
export const MAX_AUDIENCE_CONDITIONS = 50;

export const AudienceDefinitionSchema = z
  .object({
    version: z.literal(1),
    root: z.object({
      type: z.literal('group'),
      op: z.enum(['and', 'or']),
      conditions: z.array(AudienceNodeSchema).max(30),
    }),
  })
  .refine(
    (definition) =>
      definition.root.conditions.reduce(
        (sum, node) => sum + (node.type === 'group' ? node.conditions.length : 1),
        0,
      ) <= MAX_AUDIENCE_CONDITIONS,
    { error: 'too_many_conditions', path: ['root', 'conditions'] },
  );
export type AudienceDefinition = z.infer<typeof AudienceDefinitionSchema>;

/** The leaves of a definition, groups opened. */
export function audienceLeaves(definition: AudienceDefinition): AudienceLeaf[] {
  return definition.root.conditions.flatMap((node) =>
    node.type === 'group' ? node.conditions : [node],
  );
}

export const emptyAudience = (): AudienceDefinition => ({
  version: 1,
  root: { type: 'group', op: 'and', conditions: [] },
});
