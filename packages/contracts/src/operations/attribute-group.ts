// F06 §9.3 attribute groups (slice F06.4) and their events (§10). Handlers:
// apps/api/src/attributes/group.handlers.ts.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const ATTRIBUTE_GROUP_APPLIES_TO_VALUES = [
  'product_type',
  'page_type',
  'customer_type',
  'both',
  'any',
] as const;

/** Maximum groups per `attribute_group.reorder` call. */
export const MAX_REORDER_GROUPS = 500;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
/** `atg_…` or `slug:<slug>`. */
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);

export const AttributeGroupTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  status: z.enum(['draft', 'published']),
  translated_by: z.enum(['human', 'machine']),
  is_outdated: z.boolean(),
});
export type AttributeGroupTranslation = z.infer<typeof AttributeGroupTranslationSchema>;

export const AttributeGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  description: z.string().nullable(),
  sort_order: z.number().int(),
  is_collapsed_by_default: z.boolean(),
  visible_in_storefront: z.boolean(),
  applies_to: z.enum(ATTRIBUTE_GROUP_APPLIES_TO_VALUES),
  /** Attributes whose default group this is. */
  attribute_count: z.number().int(),
  translations: z.array(AttributeGroupTranslationSchema),
  metadata: Json,
  private_metadata: Json,
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type AttributeGroup = z.infer<typeof AttributeGroupSchema>;

const groupFields = {
  description: Nullable(z.string().max(500)),
  sort_order: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  is_collapsed_by_default: z.boolean().optional(),
  visible_in_storefront: z.boolean().optional(),
  applies_to: z.enum(ATTRIBUTE_GROUP_APPLIES_TO_VALUES).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const attributeGroupList = registry.define({
  name: 'attribute_group.list',
  surface: 'admin',
  kind: 'list',
  title: 'List attribute groups',
  summary:
    'Attribute groups in dashboard order. Filter by applies_to, slug or name; sort by sort_order (default), name, created_at or updated_at.',
  input: listInput(),
  output: listOutput(AttributeGroupSchema),
  permissions: ['attributes:read'],
});

export const attributeGroupCreate = registry.define({
  name: 'attribute_group.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an attribute group',
  summary:
    'A named section for attributes ("Fabric & Care"). The slug defaults to the name; `applies_to` says which attribute families can use the group.',
  input: z.object({
    name: z.string().min(1).max(100),
    slug: z.string().min(1).max(100).optional(),
    ...groupFields,
  }),
  output: AttributeGroupSchema,
  permissions: ['attributes:write'],
});

export const attributeGroupUpdate = registry.define({
  name: 'attribute_group.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an attribute group',
  summary:
    'Changes the mutable fields. `applies_to` cannot drop a family that attributes in the group still belong to.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(100).optional(),
    slug: z.string().min(1).max(100).optional(),
    ...groupFields,
  }),
  output: AttributeGroupSchema,
  permissions: ['attributes:write'],
});

export const attributeGroupReorder = registry.define({
  name: 'attribute_group.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder attribute groups',
  summary:
    'Sets the order of the groups: the listed ones first, in the given order, then the rest as they were.',
  input: z.object({
    ordered_ids: z.array(Reference).min(1).max(MAX_REORDER_GROUPS),
  }),
  output: z.object({ items: z.array(AttributeGroupSchema) }),
  permissions: ['attributes:write'],
  idempotent: true,
});

export const attributeGroupDelete = registry.define({
  name: 'attribute_group.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an attribute group',
  summary: 'Deletes the group. Attributes and type assignments that used it fall back to no group.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean(), affected_attributes: z.number().int() }),
  permissions: ['attributes:delete'],
  destructive: true,
});

export const attributeGroupTranslate = registry.define({
  name: 'attribute_group.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate an attribute group',
  summary: 'Sets the name and description of a group in a locale.',
  input: z.object({
    id: Reference,
    locale: Locale,
    name: Nullable(z.string().max(100)),
    description: Nullable(z.string().max(500)),
    status: z.enum(['draft', 'published']).optional(),
    translated_by: z.enum(['human', 'machine']).optional(),
  }),
  output: AttributeGroupTranslationSchema,
  permissions: ['attributes:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10)

const SAMPLE_GROUP = {
  id: 'atg_fab',
  name: 'Fabric & Care',
  slug: 'fabric-care',
  description: null,
  sort_order: 0,
  is_collapsed_by_default: false,
  visible_in_storefront: true,
  applies_to: 'product_type' as const,
  attribute_count: 0,
  translations: [],
  metadata: {},
  version: 1,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z',
};

/** The group snapshot of the events; `private_metadata` never leaves. */
export const AttributeGroupEventSchema = AttributeGroupSchema.omit({ private_metadata: true });

export const attributeGroupCreated = eventRegistry.define({
  type: 'attribute_group.created',
  emitterModule: 'F06',
  subjectType: 'attribute_group',
  description: 'An attribute group was created.',
  data: AttributeGroupEventSchema,
  sample: SAMPLE_GROUP,
  requiredPermission: 'attributes:read',
});

export const attributeGroupUpdated = eventRegistry.define({
  type: 'attribute_group.updated',
  emitterModule: 'F06',
  subjectType: 'attribute_group',
  description: 'An attribute group changed (fields, order or a translation).',
  data: AttributeGroupEventSchema,
  sample: SAMPLE_GROUP,
  requiredPermission: 'attributes:read',
});

export const attributeGroupDeleted = eventRegistry.define({
  type: 'attribute_group.deleted',
  emitterModule: 'F06',
  subjectType: 'attribute_group',
  description: 'An attribute group was deleted; its attributes now have no group.',
  data: z.object({
    id: z.string(),
    slug: z.string(),
    name: z.string(),
    affected_attributes: z.number().int(),
  }),
  sample: { id: 'atg_fab', slug: 'fabric-care', name: 'Fabric & Care', affected_attributes: 3 },
  requiredPermission: 'attributes:read',
});
