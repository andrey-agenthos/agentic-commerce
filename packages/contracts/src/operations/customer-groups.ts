// F14 §9.3 customer groups (slice F14.7): static and rule-based groups, members, the rules preview
// and recompute (§8.5), and their events (§10.1). Handlers: apps/api/src/customers.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { CustomerSchema } from './customer.js';
import { registry } from './registry.js';

export const MAX_CUSTOMER_GROUPS = 200;
export const MAX_GROUPS_PER_CUSTOMER = 50;
export const MAX_GROUP_MEMBERS_PER_CALL = 1000;
export const MAX_GROUP_RULE_CONDITIONS = 30;

export const CUSTOMER_GROUP_KIND_VALUES = ['static', 'rule_based'] as const;
export const CUSTOMER_GROUP_STATUS_VALUES = ['active', 'archived'] as const;

/** The condition fields of F14 §8.5.1. */
export const GROUP_RULE_FIELDS = [
  'orders_count',
  'spent',
  'ltv',
  'aov',
  'returns_count',
  'first_order_at',
  'last_order_at',
  'created_at',
  'country',
  'country_area',
  'city',
  'postal_code_prefix',
  'email_domain',
  'tags',
  'has_vat_id',
  'is_email_confirmed',
  'is_guest_profile',
  'vat_id_status',
  'company_name',
  'locale',
  'signup_channel',
  'rfm_segment',
  'loyalty_tier',
  'email_marketing_consent',
  'member_of_group',
] as const;

const Condition = z.object({
  /** One of the §8.5.1 fields, or `metadata.<key>`. */
  field: z.string().min(1).max(100),
  op: z.string().min(1).max(40),
  value: z.unknown().optional(),
});
const Match = z.enum(['all', 'any']);

export const GroupRulesSchema = z.object({
  match: Match,
  conditions: z
    .array(
      z.union([
        Condition,
        z.object({
          group: z.object({ match: Match, conditions: z.array(Condition).min(1) }),
        }),
      ]),
    )
    .min(1),
});
export type GroupRules = z.infer<typeof GroupRulesSchema>;

export const CustomerGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  kind: z.enum(CUSTOMER_GROUP_KIND_VALUES),
  rules: GroupRulesSchema.nullable(),
  status: z.enum(CUSTOMER_GROUP_STATUS_VALUES),
  color: z.string().nullable(),
  auto_assign_on_signup: z.boolean(),
  is_storefront_visible: z.boolean(),
  member_count: z.number().int(),
  recompute_status: z.enum(['idle', 'queued', 'running', 'failed']),
  last_recomputed_at: z.iso.datetime().nullable(),
  last_recompute_error: z.string().nullable(),
  rules_version: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type CustomerGroup = z.infer<typeof CustomerGroupSchema>;

const Id = z.string().min(1).max(300);
const Color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/)
  .nullable()
  .optional();
const writable = {
  name: z.string().min(1).max(100),
  slug: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).nullable().optional(),
  color: Color,
  auto_assign_on_signup: z.boolean().optional(),
  is_storefront_visible: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
};

export const customerGroupList = registry.define({
  name: 'customer_group.list',
  surface: 'admin',
  kind: 'list',
  title: 'List customer groups',
  summary:
    'Customer groups by name. `kind` (static, rule_based) and `status` (active, archived) narrow the list; `search` matches name and slug.',
  input: listInput({
    kind: z.enum(CUSTOMER_GROUP_KIND_VALUES).optional(),
    status: z.enum(CUSTOMER_GROUP_STATUS_VALUES).optional(),
  }),
  output: listOutput(CustomerGroupSchema),
  permissions: ['customers:read'],
});

export const customerGroupGet = registry.define({
  name: 'customer_group.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a customer group',
  summary: 'One customer group by id (`cgr_…`) or slug.',
  input: z.object({ id: Id }),
  output: CustomerGroupSchema,
  permissions: ['customers:read'],
});

export const customerGroupCreate = registry.define({
  name: 'customer_group.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a customer group',
  summary:
    'A static group (members added by staff, import, API or on sign-up) or a rule-based group (members computed from `rules`, F14 §8.5). The kind cannot change later. A rule-based group computes its members in the background (`recompute_status`). At most 200 groups per environment.',
  input: z.object({
    ...writable,
    kind: z.enum(CUSTOMER_GROUP_KIND_VALUES).optional(),
    rules: GroupRulesSchema.optional(),
  }),
  output: CustomerGroupSchema,
  permissions: ['customers:write'],
});

export const customerGroupUpdate = registry.define({
  name: 'customer_group.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a customer group',
  summary:
    'Changes name, slug, description, colour, visibility, sign-up assignment (static groups) or rules (rule-based groups; a change queues a recompute and raises `rules_version`).',
  input: z.object({
    id: Id,
    ...writable,
    name: writable.name.optional(),
    rules: GroupRulesSchema.optional(),
  }),
  output: CustomerGroupSchema,
  permissions: ['customers:write'],
});

export const customerGroupArchive = registry.define({
  name: 'customer_group.archive',
  surface: 'admin',
  kind: 'action',
  title: 'Archive a customer group',
  summary:
    'Archived groups keep their members but price lists, promotions and checkout ignore them.',
  input: z.object({ id: Id }),
  output: CustomerGroupSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

export const customerGroupUnarchive = registry.define({
  name: 'customer_group.unarchive',
  surface: 'admin',
  kind: 'action',
  title: 'Unarchive a customer group',
  summary: 'Makes an archived group active again.',
  input: z.object({ id: Id }),
  output: CustomerGroupSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

export const customerGroupDelete = registry.define({
  name: 'customer_group.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a customer group',
  summary:
    'Deletes a group and its memberships. A group a price list is assigned to is refused with DEPENDENCY unless `force` is true, which also needs `price_lists:write` and `discounts:write` and removes those assignments.',
  input: z.object({ id: Id, force: z.boolean().optional() }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['customers:delete'],
  destructive: true,
});

export const customerGroupAddMembers = registry.define({
  name: 'customer_group.add_members',
  surface: 'admin',
  kind: 'action',
  title: 'Add customers to a static group',
  summary:
    'Adds up to 1000 customers (`cus_…`) to a static group, optionally until `valid_until`. Customers already in the group, unknown, deleted or already in 50 groups are skipped. Rule-based groups refuse with GROUP_IS_RULE_BASED.',
  input: z.object({
    id: Id,
    customer_ids: z.array(Id).min(1).max(MAX_GROUP_MEMBERS_PER_CALL),
    valid_until: z.iso.datetime({ offset: true }).nullable().optional(),
  }),
  output: z.object({ added: z.number().int(), skipped: z.number().int() }),
  permissions: ['customers:write'],
  idempotent: true,
});

export const customerGroupRemoveMembers = registry.define({
  name: 'customer_group.remove_members',
  surface: 'admin',
  kind: 'action',
  title: 'Remove customers from a static group',
  summary:
    'Removes up to 1000 customers from a static group. Rule-based groups refuse with GROUP_IS_RULE_BASED.',
  input: z.object({
    id: Id,
    customer_ids: z.array(Id).min(1).max(MAX_GROUP_MEMBERS_PER_CALL),
  }),
  output: z.object({ removed: z.number().int() }),
  permissions: ['customers:write'],
  idempotent: true,
});

export const customerGroupMembers = registry.define({
  name: 'customer_group.members',
  surface: 'admin',
  kind: 'list',
  title: 'List the members of a customer group',
  summary:
    'The customers in a group, most recently added first, with when they were added and until when (static groups).',
  input: listInput({ id: Id }),
  output: listOutput(
    CustomerSchema.extend({
      membership: z.object({
        source: z.string(),
        added_at: z.iso.datetime(),
        valid_until: z.iso.datetime().nullable(),
      }),
    }),
  ),
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/customer-group/{id}/members' },
});

export const customerGroupPreviewRules = registry.define({
  name: 'customer_group.preview_rules',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview group rules',
  summary:
    'A dry run of rules: how many active or disabled customers match now and a sample of 10. Changes nothing.',
  input: z.object({ rules: GroupRulesSchema }),
  output: z.object({ matching_count: z.number().int(), sample: z.array(CustomerSchema) }),
  permissions: ['customers:read'],
});

export const customerGroupRecompute = registry.define({
  name: 'customer_group.recompute',
  surface: 'admin',
  kind: 'action',
  title: 'Recompute a rule-based group',
  summary:
    'Queues a full recompute of the members of a rule-based group (`recompute_status: queued`). Static groups refuse with NOT_RULE_BASED.',
  input: z.object({ id: Id }),
  output: CustomerGroupSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events

const SAMPLE_GROUP: CustomerGroup = {
  id: 'cgr_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Wholesale',
  slug: 'wholesale',
  description: null,
  kind: 'static',
  rules: null,
  status: 'active',
  color: '#2f6fde',
  auto_assign_on_signup: false,
  is_storefront_visible: false,
  member_count: 12,
  recompute_status: 'idle',
  last_recomputed_at: null,
  last_recompute_error: null,
  rules_version: 1,
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

const groupEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer_group',
    description,
    data: CustomerGroupSchema,
    sample: SAMPLE_GROUP,
    requiredPermission: 'customers:read',
  });
export const customerGroupCreated = groupEvent(
  'customer_group.created',
  'A customer group was created.',
);
export const customerGroupUpdated = groupEvent(
  'customer_group.updated',
  'A customer group changed (fields, rules, archive or unarchive).',
);
export const customerGroupDeleted = groupEvent(
  'customer_group.deleted',
  'A customer group was deleted with its memberships.',
);

export const customerGroupMembershipChanged = eventRegistry.define({
  type: 'customer.group_membership_changed',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'A customer joined or left groups: staff or API changes of a static group, sign-up assignment, or a rule evaluation. One event per customer per change.',
  data: z.object({
    customer_id: z.string(),
    added_group_ids: z.array(z.string()),
    removed_group_ids: z.array(z.string()),
    source: z.string(),
  }),
  sample: {
    customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
    added_group_ids: ['cgr_2KqX7mQ2nWc9RtYb1KzLpE'],
    removed_group_ids: [],
    source: 'rule',
  },
  requiredPermission: 'customers:read',
});
