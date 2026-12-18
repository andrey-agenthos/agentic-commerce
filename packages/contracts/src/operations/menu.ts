// F21 §9.3, §9.6 menus (slice F21.7, MVP part) and their events (§10.1). Handlers:
// apps/api/src/content. The dashboard edits a whole tree and saves it with `menu.replace_tree`;
// the item-level operations (`menu_item.create/update/delete/move`) and `menu.duplicate` come
// with the rest of F21.7.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const MENU_PLACEMENT_VALUES = [
  'header',
  'footer',
  'mobile',
  'sidebar',
  'account',
  'checkout',
  'custom',
] as const;
export const MENU_LINK_TYPE_VALUES = [
  'category',
  'collection',
  'page',
  'product',
  'brand',
  'url',
  'none',
] as const;
export type MenuLinkType = (typeof MENU_LINK_TYPE_VALUES)[number];
export const MENU_BADGE_STYLE_VALUES = ['default', 'highlight', 'sale', 'new'] as const;
export const MENU_REL_VALUES = ['nofollow', 'noopener', 'noreferrer', 'sponsored', 'ugc'] as const;
/** BR-F21-30. */
export const MAX_MENU_ITEMS = 500;
export const MAX_MENUS = 50;

const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Reference = z.string().min(1).max(300);
const Locale = z.string().min(2).max(35);
const ExpectedVersion = z.number().int().min(1).optional();

const ItemTranslationSchema = z.object({
  locale: z.string(),
  name: z.string().nullable(),
  badge: z.string().nullable(),
  description: z.string().nullable(),
  url: z.string().nullable(),
});

/** The target of a linked item: its public id, plus its admin label when the target exists. */
const TargetSchema = z.object({
  type: z.enum(['category', 'collection', 'page', 'product', 'brand']),
  id: z.string(),
});

export type MenuItemShape = {
  id: string;
  parent_id: string | null;
  depth: number;
  sort: number;
  name: string;
  link_type: MenuLinkType;
  target: z.infer<typeof TargetSchema> | null;
  url: string | null;
  use_target_name: boolean;
  open_in_new_tab: boolean;
  rel: string[];
  badge: string | null;
  badge_style: (typeof MENU_BADGE_STYLE_VALUES)[number] | null;
  image_asset_id: string | null;
  description: string | null;
  style_hint: string | null;
  is_visible: boolean;
  channel_visibility: 'all' | 'selected';
  channel_ids: string[];
  visible_from: string | null;
  visible_until: string | null;
  translations: z.infer<typeof ItemTranslationSchema>[];
  children: MenuItemShape[];
};

export const MenuItemSchema: z.ZodType<MenuItemShape> = z.lazy(() =>
  z.object({
    id: z.string(),
    parent_id: z.string().nullable(),
    depth: z.number().int(),
    sort: z.number().int(),
    name: z.string(),
    link_type: z.enum(MENU_LINK_TYPE_VALUES),
    target: TargetSchema.nullable(),
    url: z.string().nullable(),
    use_target_name: z.boolean(),
    open_in_new_tab: z.boolean(),
    rel: z.array(z.string()),
    badge: z.string().nullable(),
    badge_style: z.enum(MENU_BADGE_STYLE_VALUES).nullable(),
    image_asset_id: z.string().nullable(),
    description: z.string().nullable(),
    style_hint: z.string().nullable(),
    is_visible: z.boolean(),
    channel_visibility: z.enum(['all', 'selected']),
    channel_ids: z.array(z.string()),
    visible_from: z.iso.datetime().nullable(),
    visible_until: z.iso.datetime().nullable(),
    translations: z.array(ItemTranslationSchema),
    children: z.array(MenuItemSchema),
  }),
);
export type MenuItem = MenuItemShape;

const MenuFields = {
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  placement: z.enum(MENU_PLACEMENT_VALUES),
  description: z.string().nullable(),
  max_depth: z.number().int(),
  channel_visibility: z.enum(['all', 'selected']),
  channel_ids: z.array(z.string()),
  hide_unavailable_targets: z.boolean(),
  item_count: z.number().int(),
  metadata: z.record(z.string(), z.unknown()),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
};
export const MenuSummarySchema = z.object(MenuFields);
export type MenuSummary = z.infer<typeof MenuSummarySchema>;
export const MenuSchema = z.object({ ...MenuFields, items: z.array(MenuItemSchema) });
export type Menu = z.infer<typeof MenuSchema>;

export type MenuItemInputShape = {
  id?: string | undefined;
  name: string;
  link_type: MenuLinkType;
  target_id?: string | null | undefined;
  url?: string | null | undefined;
  use_target_name?: boolean | undefined;
  open_in_new_tab?: boolean | undefined;
  rel?: (typeof MENU_REL_VALUES)[number][] | undefined;
  badge?: string | null | undefined;
  badge_style?: (typeof MENU_BADGE_STYLE_VALUES)[number] | null | undefined;
  image_asset_id?: string | null | undefined;
  description?: string | null | undefined;
  style_hint?: string | null | undefined;
  is_visible?: boolean | undefined;
  channel_visibility?: 'all' | 'selected' | undefined;
  channel_ids?: string[] | undefined;
  visible_from?: string | null | undefined;
  visible_until?: string | null | undefined;
  children?: MenuItemInputShape[] | undefined;
};

/** One node of the tree `menu.create` and `menu.replace_tree` take; its place gives `sort`. */
export const MenuItemInputSchema: z.ZodType<MenuItemInputShape> = z.lazy(() =>
  z.object({
    id: z.string().min(1).max(100).optional(),
    name: z.string().min(1).max(128),
    link_type: z.enum(MENU_LINK_TYPE_VALUES),
    /** The public id of the category, collection, page, product or brand. */
    target_id: Nullable(z.string().min(1).max(100)),
    url: Nullable(z.string().min(1).max(2048)),
    use_target_name: z.boolean().optional(),
    open_in_new_tab: z.boolean().optional(),
    rel: z.array(z.enum(MENU_REL_VALUES)).max(5).optional(),
    badge: Nullable(z.string().max(24)),
    badge_style: Nullable(z.enum(MENU_BADGE_STYLE_VALUES)),
    image_asset_id: Nullable(z.string().min(1).max(100)),
    description: Nullable(z.string().max(255)),
    style_hint: Nullable(z.string().max(64)),
    is_visible: z.boolean().optional(),
    channel_visibility: z.enum(['all', 'selected']).optional(),
    channel_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
    visible_from: Nullable(z.iso.datetime()),
    visible_until: Nullable(z.iso.datetime()),
    children: z.array(MenuItemInputSchema).max(MAX_MENU_ITEMS).optional(),
  }),
);
export type MenuItemInput = MenuItemInputShape;

const MenuWritable = {
  description: Nullable(z.string().max(500)),
  max_depth: z.number().int().min(1).max(5).optional(),
  channel_visibility: z.enum(['all', 'selected']).optional(),
  channel_ids: z.array(z.string().min(1).max(100)).max(100).optional(),
  hide_unavailable_targets: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
};

export const menuCreate = registry.define({
  name: 'menu.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a menu',
  summary:
    'Adds a navigation menu (header, footer …) with an optional item tree. Items deeper than `max_depth` are MENU_DEPTH_EXCEEDED; `url` items take http(s), mailto:, tel: or a path.',
  input: z.object({
    name: z.string().min(1).max(128),
    slug: z.string().min(1).max(128).optional(),
    placement: z.enum(MENU_PLACEMENT_VALUES).optional(),
    ...MenuWritable,
    items: z.array(MenuItemInputSchema).max(MAX_MENU_ITEMS).optional(),
  }),
  output: MenuSchema,
  permissions: ['menus:write'],
});

export const menuUpdate = registry.define({
  name: 'menu.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a menu',
  summary:
    'Changes the menu fields (not its items: use menu.replace_tree). Lowering `max_depth` below an existing item is MENU_DEPTH_EXCEEDED.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(128).optional(),
    slug: z.string().min(1).max(128).optional(),
    placement: z.enum(MENU_PLACEMENT_VALUES).optional(),
    ...MenuWritable,
  }),
  output: MenuSchema,
  permissions: ['menus:write'],
});

export const menuGet = registry.define({
  name: 'menu.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a menu',
  summary: 'One menu with its full item tree (hidden items included), by id or `slug:<slug>`.',
  input: z.object({ id: Reference }),
  output: MenuSchema,
  permissions: ['menus:read'],
});

export const menuList = registry.define({
  name: 'menu.list',
  surface: 'admin',
  kind: 'list',
  title: 'List menus',
  summary: 'The navigation menus of the environment with their item counts.',
  input: listInput(),
  output: listOutput(MenuSummarySchema),
  permissions: ['menus:read'],
});

export const menuDelete = registry.define({
  name: 'menu.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a menu',
  summary: 'Deletes a menu and all its items.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.literal(true) }),
  permissions: ['menus:delete'],
  destructive: true,
});

export const menuReplaceTree = registry.define({
  name: 'menu.replace_tree',
  surface: 'admin',
  kind: 'action',
  title: 'Replace the items of a menu',
  summary:
    'Saves the whole item tree: items with an `id` of this menu are updated, new ones created, items missing from the tree deleted (with their translations). The order in each list is the sort order.',
  input: z.object({
    id: Reference,
    expected_version: ExpectedVersion,
    items: z.array(MenuItemInputSchema).max(MAX_MENU_ITEMS),
  }),
  output: MenuSchema,
  permissions: ['menus:write'],
});

export const menuItemTranslate = registry.define({
  name: 'menu_item.translate',
  surface: 'admin',
  kind: 'action',
  title: 'Translate a menu item',
  summary:
    'Sets the label, badge, description or (url items) URL of a menu item in an enabled locale other than the default. Null clears a field.',
  input: z.object({
    id: Reference,
    locale: Locale,
    name: Nullable(z.string().min(1).max(128)),
    badge: Nullable(z.string().max(24)),
    description: Nullable(z.string().max(255)),
    url: Nullable(z.string().min(1).max(2048)),
  }),
  output: ItemTranslationSchema,
  permissions: ['menus:write'],
});

// ---------------------------------------------------------------------------------------------
// Storefront (§9.6)

export type StorefrontMenuItemShape = {
  id: string;
  name: string;
  url: string | null;
  link_type: MenuLinkType;
  target: { type: string; id: string; slug: string } | null;
  open_in_new_tab: boolean;
  rel: string[];
  badge: { text: string; style: string | null } | null;
  image_asset_id: string | null;
  description: string | null;
  style_hint: string | null;
  children: StorefrontMenuItemShape[];
};

export const StorefrontMenuItemSchema: z.ZodType<StorefrontMenuItemShape> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    url: z.string().nullable(),
    link_type: z.enum(MENU_LINK_TYPE_VALUES),
    target: z.object({ type: z.string(), id: z.string(), slug: z.string() }).nullable(),
    open_in_new_tab: z.boolean(),
    rel: z.array(z.string()),
    badge: z.object({ text: z.string(), style: z.string().nullable() }).nullable(),
    image_asset_id: z.string().nullable(),
    description: z.string().nullable(),
    style_hint: z.string().nullable(),
    children: z.array(StorefrontMenuItemSchema),
  }),
);
export type StorefrontMenuItem = StorefrontMenuItemShape;

export const StorefrontMenuSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  locale: z.string(),
  items: z.array(StorefrontMenuItemSchema),
});
export type StorefrontMenu = z.infer<typeof StorefrontMenuSchema>;

export const storefrontMenuGet = registry.define({
  name: 'storefront_menu.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a menu',
  summary:
    'A menu by slug with the items visible in the channel now (BR-F21-32): hidden, scheduled-out and channel-excluded items drop with their children, linked items whose target is not visible drop when the menu hides unavailable targets, headings without visible children drop. Labels and URLs are in the request locale.',
  input: z.object({
    slug: z.string().min(1).max(128),
    channel: z.string().min(1).max(100).optional(),
    locale: Locale.optional(),
  }),
  output: StorefrontMenuSchema,
  http: { method: 'GET', path: '/menu' },
  channelScoped: true,
  permissions: [],
  mcp: { exclude: true },
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

const SAMPLE_MENU = {
  id: 'mnu_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Main navigation',
  slug: 'header',
  placement: 'header' as const,
  description: null,
  max_depth: 3,
  channel_visibility: 'all' as const,
  channel_ids: [],
  hide_unavailable_targets: true,
  item_count: 0,
  metadata: {},
  version: 1,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  items: [],
};

const menuEvent = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F21',
    subjectType: 'menu',
    description,
    data: MenuSchema,
    sample: SAMPLE_MENU,
    requiredPermission: 'menus:read',
  });
export const menuCreated = menuEvent('menu.created', 'A menu was created.');
export const menuUpdated = menuEvent('menu.updated', 'A menu or its items changed.');
export const menuDeleted = menuEvent('menu.deleted', 'A menu was deleted.');
