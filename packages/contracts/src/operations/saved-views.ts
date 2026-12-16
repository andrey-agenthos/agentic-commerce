// F25 §9.2–9.3 (slice F25.5): saved list views, user preferences and recently visited items.
// Handlers: apps/api/src/saved-views.
import { z } from 'zod';
import { registry } from './registry.js';

/** Lists that can have saved views, with the permission that opens each (F25 §8.3 list registry). */
export const SAVED_VIEW_RESOURCES = {
  orders: 'orders:read',
  draft_orders: 'orders:read',
  returns: 'orders:read',
  checkouts: 'orders:read',
  products: 'products:read',
  customers: 'customers:read',
  price_lists: 'products:read',
  promotions: 'discounts:read',
  vouchers: 'discounts:read',
  gift_cards: 'gift_cards:read',
  segments: 'customers:read',
  pages: 'pages:read',
  assets: 'assets:read',
} as const;
export type SavedViewResource = keyof typeof SAVED_VIEW_RESOURCES;
export const SAVED_VIEW_LIMIT = 50;

const ResourceKey = z.enum(
  Object.keys(SAVED_VIEW_RESOURCES) as [SavedViewResource, ...SavedViewResource[]],
);
const Ref = z.string().min(1).max(100);

/** §5.1.1. The filter is checked against the list's own schema by the list registry when it exists. */
export const SavedViewDefinitionSchema = z.object({
  filter: z.record(z.string(), z.unknown()).default({}),
  search: z.string().max(200).default(''),
  sort: z
    .array(z.object({ field: z.string().min(1).max(100), direction: z.enum(['asc', 'desc']) }))
    .max(3)
    .default([]),
  columns: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        width: z.number().int().min(48).max(800).optional(),
        pinned: z.enum(['left', 'right']).nullable().optional(),
      }),
    )
    .max(100)
    .default([]),
  density: z.enum(['comfortable', 'compact']).optional(),
  page_size: z.number().int().min(10).max(250).optional(),
  /** Channel slugs; overrides the header filter while the view is active (F25 §5.1.1). */
  channel_ids: z.array(z.string().max(100)).max(100).optional(),
  group_by: z.string().max(100).nullable().optional(),
});
export type SavedViewDefinition = z.infer<typeof SavedViewDefinitionSchema>;

export const SavedViewSchema = z.object({
  id: Ref,
  resource_key: ResourceKey,
  name: z.string(),
  description: z.string().nullable(),
  owner_user_id: z.string().nullable(),
  visibility: z.enum(['private', 'shared']),
  shared_role_ids: z.array(z.string()),
  is_system: z.boolean(),
  definition: SavedViewDefinitionSchema,
  definition_schema_version: z.number().int(),
  icon: z.string().nullable(),
  color: z.string().nullable(),
  sort_order: z.number().int(),
  /** The caller may edit or delete it. */
  can_edit: z.boolean(),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type SavedView = z.infer<typeof SavedViewSchema>;

const Color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const Writable = {
  name: z.string().trim().min(1).max(80),
  description: z.string().max(300).nullable().optional(),
  icon: z.string().max(60).nullable().optional(),
  color: Color.nullable().optional(),
};

export const savedViewList = registry.define({
  name: 'saved_view.list',
  surface: 'admin',
  kind: 'get',
  title: 'List saved views',
  summary:
    'The views of one list the caller can see: system views, views shared with a role they hold (or with everyone), and their own, with the id of their default view.',
  input: z.object({
    resource_key: ResourceKey,
    include_system: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .default(true),
  }),
  output: z.object({ items: z.array(SavedViewSchema), default_view_id: z.string().nullable() }),
  permissions: ['dashboard:read'],
  http: { method: 'GET', path: '/saved-view' },
});

export const savedViewGet = registry.define({
  name: 'saved_view.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a saved view',
  summary: 'Reads one saved view the caller can see.',
  input: z.object({ id: Ref }),
  output: SavedViewSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
});

export const savedViewCreate = registry.define({
  name: 'saved_view.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a saved view',
  summary:
    'Saves the filters, search, sort and columns of a list. A shared view needs `dashboard:manage_shared_views`; at most 50 private views per person and list, and 50 shared views per list.',
  input: z.object({
    resource_key: ResourceKey,
    visibility: z.enum(['private', 'shared']).default('private'),
    shared_role_ids: z.array(Ref).max(50).optional(),
    definition: SavedViewDefinitionSchema,
    ...Writable,
  }),
  output: SavedViewSchema,
  permissions: ['dashboard:read'],
});

export const savedViewUpdate = registry.define({
  name: 'saved_view.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a saved view',
  summary: 'Changes a view of the caller, or a shared view for someone who manages them.',
  input: z.object({
    id: Ref,
    name: Writable.name.optional(),
    description: Writable.description,
    icon: Writable.icon,
    color: Writable.color,
    visibility: z.enum(['private', 'shared']).optional(),
    shared_role_ids: z.array(Ref).max(50).optional(),
    definition: SavedViewDefinitionSchema.optional(),
  }),
  output: SavedViewSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
});

export const savedViewDelete = registry.define({
  name: 'saved_view.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a saved view',
  summary:
    'Deletes a view of the caller, or a shared view for someone who manages them. System views cannot be deleted.',
  input: z.object({ id: Ref }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
});

export const savedViewReorder = registry.define({
  name: 'saved_view.reorder',
  surface: 'admin',
  kind: 'action',
  title: 'Reorder shared views',
  summary: 'Sets the order of the system and shared views of a list in its view tabs.',
  input: z.object({ resource_key: ResourceKey, ids: z.array(Ref).min(1).max(100) }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['dashboard:manage_shared_views'],
  mcp: { exclude: true },
  http: { path: '/saved-view/reorder' },
});

export const savedViewSetDefault = registry.define({
  name: 'saved_view.set_default',
  surface: 'admin',
  kind: 'action',
  title: 'Set my default view',
  summary: 'Chooses which view a list opens with for the caller; null restores the list default.',
  input: z.object({ resource_key: ResourceKey, id: Ref.nullable() }),
  output: z.object({ default_view_id: z.string().nullable() }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { path: '/saved-view/set-default' },
});

export const savedViewDuplicate = registry.define({
  name: 'saved_view.duplicate',
  surface: 'admin',
  kind: 'action',
  title: 'Duplicate a saved view',
  summary: 'Copies a visible view under a new name, as private or shared.',
  input: z.object({
    id: Ref,
    name: Writable.name,
    visibility: z.enum(['private', 'shared']).default('private'),
  }),
  output: SavedViewSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { path: '/saved-view/duplicate' },
});

const PreferenceKey = z.string().min(1).max(100);

export const userPreferenceGet = registry.define({
  name: 'user_preference.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get my preferences',
  summary:
    "Reads the caller's UI preferences of this environment by key; `lists.*` reads every list. Keys without a stored value return their catalog default, flagged.",
  input: z.object({
    keys: z.union([z.array(PreferenceKey).min(1).max(100), z.string().min(1).max(2000)]),
  }),
  output: z.object({
    values: z.record(z.string(), z.unknown()),
    defaults: z.array(z.string()),
  }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { method: 'GET', path: '/user-preference' },
});

export const userPreferenceSet = registry.define({
  name: 'user_preference.set',
  surface: 'admin',
  kind: 'update',
  title: 'Change my preferences',
  summary:
    "Stores values for catalog keys. Each value is checked against the key's schema and must stay under 16 KB.",
  input: z.object({
    items: z
      .array(z.object({ key: PreferenceKey, value: z.unknown() }))
      .min(1)
      .max(50),
  }),
  output: z.object({ values: z.record(z.string(), z.unknown()) }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  supportsExpectedVersion: false,
  http: { method: 'PUT', path: '/user-preference' },
});

export const userPreferenceDelete = registry.define({
  name: 'user_preference.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Reset my preferences',
  summary: 'Deletes stored values so the catalog defaults apply again.',
  input: z.object({ keys: z.array(PreferenceKey).min(1).max(100) }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { method: 'POST', path: '/user-preference/delete' },
});

export const navRecordVisit = registry.define({
  name: 'nav.record_visit',
  surface: 'admin',
  kind: 'action',
  title: 'Record a visit',
  summary: "Moves an entity to the front of the caller's recent items (at most 20).",
  input: z.object({
    entity_type: z.string().min(1).max(60),
    entity_id: z.string().min(1).max(100),
    label: z.string().min(1).max(160),
    route: z.string().min(1).max(500),
  }),
  output: z.object({ ok: z.literal(true) }),
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { path: '/nav/record-visit' },
});
