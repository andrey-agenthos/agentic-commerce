import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

// F14 §9.4 / §9.7 wishlists (slice F14.11). Anonymous lists are reached with the token returned
// by `storefront_wishlist.create_anonymous` or the first `item_add`, sent as `anonymous_token` in
// the body (handlers do not read headers, and a token never goes into a URL).

const Ref = z.string().min(1).max(100);
const AnonymousToken = z.string().min(20).max(200);
const Money = z.object({ amount: z.string(), currency: z.string() });
export const WISHLIST_VISIBILITY_VALUES = ['private', 'link', 'public'] as const;

export const WishlistItemSchema = z.object({
  id: z.string(),
  product_id: z.string(),
  variant_id: z.string().nullable(),
  product_name: z.string(),
  quantity: z.number().int(),
  note: z.string().nullable(),
  added_price: Money.nullable(),
  price: Money.nullable(),
  price_dropped: z.boolean(),
  is_available: z.boolean(),
  metadata: z.record(z.string(), z.unknown()),
  added_at: z.iso.datetime(),
});
export type WishlistItem = z.infer<typeof WishlistItemSchema>;

export const WishlistSchema = z.object({
  id: z.string(),
  customer_id: z.string().nullable(),
  channel_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  is_default: z.boolean(),
  visibility: z.enum(WISHLIST_VISIBILITY_VALUES),
  share_token: z.string().nullable(),
  item_count: z.number().int(),
  expires_at: z.iso.datetime().nullable(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type Wishlist = z.infer<typeof WishlistSchema>;

export const WishlistDetailSchema = WishlistSchema.extend({ items: z.array(WishlistItemSchema) });
export type WishlistDetail = z.infer<typeof WishlistDetailSchema>;

/** The read-only view of a shared list (BR-F14-53): no owner email, first name only. */
export const SharedWishlistSchema = z.object({
  name: z.string(),
  description: z.string().nullable(),
  owner_first_name: z.string().nullable(),
  items: z.array(WishlistItemSchema),
});

const Owned = { id: Ref, anonymous_token: AnonymousToken.optional() };

// ---------------------------------------------------------------------------------------------
// Storefront

export const storefrontWishlistList = registry.define({
  name: 'storefront_wishlist.list',
  surface: 'storefront',
  kind: 'read_action',
  title: 'List my wishlists',
  summary: "The signed-in shopper's wishlists with their item counts, the default first.",
  input: z.object({}),
  output: z.object({ items: z.array(WishlistSchema) }),
  permissions: [],
  http: { method: 'GET', path: '/wishlist' },
});

export const storefrontWishlistGet = registry.define({
  name: 'storefront_wishlist.get',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Get a wishlist',
  summary:
    "One of the shopper's wishlists (or the anonymous one of `anonymous_token`) with its items, their live price in the list's channel, the price when added and whether it dropped.",
  input: z.object(Owned),
  output: WishlistDetailSchema,
  permissions: [],
  http: { method: 'POST', path: '/wishlist/{id}/get' },
});

export const storefrontWishlistCreate = registry.define({
  name: 'storefront_wishlist.create',
  surface: 'storefront',
  kind: 'create',
  title: 'Create a wishlist',
  summary: 'A new named wishlist of the signed-in shopper, up to the store limit (WISHLIST_LIMIT).',
  input: z.object({
    channel: Ref,
    name: z.string().min(1).max(100),
    description: z.string().max(500).optional(),
    visibility: z.enum(WISHLIST_VISIBILITY_VALUES).default('private'),
  }),
  output: WishlistDetailSchema,
  permissions: [],
  http: { path: '/wishlist' },
});

export const storefrontWishlistCreateAnonymous = registry.define({
  name: 'storefront_wishlist.create_anonymous',
  surface: 'storefront',
  kind: 'action',
  title: 'Start an anonymous wishlist',
  summary:
    'A wishlist without an account. `anonymous_token` is returned once: keep it to read and change the list, and pass it as `anonymous_wishlist_token` when the shopper signs in to merge the list into their default wishlist.',
  input: z.object({ channel: Ref }),
  output: z.object({ wishlist: WishlistDetailSchema, anonymous_token: z.string() }),
  permissions: [],
  http: { path: '/wishlist/anonymous' },
});

export const storefrontWishlistUpdate = registry.define({
  name: 'storefront_wishlist.update',
  surface: 'storefront',
  kind: 'action',
  title: 'Update a wishlist',
  summary:
    'Renames a wishlist or changes its visibility. A list shared by link gets a `share_token`; anonymous lists stay private.',
  input: z.object({
    ...Owned,
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).nullable().optional(),
    visibility: z.enum(WISHLIST_VISIBILITY_VALUES).optional(),
  }),
  output: WishlistDetailSchema,
  permissions: [],
  http: { path: '/wishlist/{id}/update' },
});

export const storefrontWishlistDelete = registry.define({
  name: 'storefront_wishlist.delete',
  surface: 'storefront',
  kind: 'action',
  title: 'Delete a wishlist',
  summary: 'Deletes the list and its items. The next add without a list recreates the default.',
  input: z.object(Owned),
  output: z.object({ deleted: z.literal(true) }),
  permissions: [],
  destructive: true,
  http: { path: '/wishlist/{id}/delete' },
});

export const storefrontWishlistItemAdd = registry.define({
  name: 'storefront_wishlist.item_add',
  surface: 'storefront',
  kind: 'action',
  title: 'Add a product to a wishlist',
  summary:
    "Adds a product (or one variant) to `wishlist_id`, else to the shopper's default list, else to the anonymous list of `anonymous_token`, else to a new anonymous list whose token is returned. Adding an item again updates its quantity and note, not the price when added.",
  input: z.object({
    wishlist_id: Ref.optional(),
    anonymous_token: AnonymousToken.optional(),
    channel: Ref.optional(),
    product_id: Ref,
    variant_id: Ref.optional(),
    quantity: z.number().int().min(1).max(999).optional(),
    note: z.string().max(500).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
  output: z.object({ wishlist: WishlistDetailSchema, anonymous_token: z.string().nullable() }),
  permissions: [],
  http: { path: '/wishlist/items' },
});

export const storefrontWishlistItemUpdate = registry.define({
  name: 'storefront_wishlist.item_update',
  surface: 'storefront',
  kind: 'action',
  title: 'Update a wishlist item',
  summary: 'Changes the quantity, the note or the variant of an item.',
  input: z.object({
    ...Owned,
    item_id: Ref,
    quantity: z.number().int().min(1).max(999).optional(),
    note: z.string().max(500).nullable().optional(),
    variant_id: Ref.nullable().optional(),
  }),
  output: WishlistDetailSchema,
  permissions: [],
  http: { path: '/wishlist/{id}/items/{item_id}/update' },
});

export const storefrontWishlistItemRemove = registry.define({
  name: 'storefront_wishlist.item_remove',
  surface: 'storefront',
  kind: 'action',
  title: 'Remove a wishlist item',
  summary: 'Removes one item from the list.',
  input: z.object({ ...Owned, item_id: Ref }),
  output: WishlistDetailSchema,
  permissions: [],
  http: { path: '/wishlist/{id}/items/{item_id}/remove' },
});

export const storefrontWishlistRotateShareToken = registry.define({
  name: 'storefront_wishlist.rotate_share_token',
  surface: 'storefront',
  kind: 'action',
  title: 'Change the share link of a wishlist',
  summary: 'A new `share_token`: the old share link stops working.',
  input: z.object({ id: Ref }),
  output: WishlistDetailSchema,
  permissions: [],
  http: { path: '/wishlist/{id}/rotate-share-token' },
});

export const storefrontWishlistGetShared = registry.define({
  name: 'storefront_wishlist.get_shared',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Open a shared wishlist',
  summary:
    "A wishlist shared by link, read-only: its name, description, the owner's first name and the items. NOT_FOUND when the list is private or the token was rotated.",
  input: z.object({ share_token: z.string().min(10).max(100) }),
  output: SharedWishlistSchema,
  permissions: [],
  http: { method: 'GET', path: '/wishlist/shared/{share_token}' },
});

// ---------------------------------------------------------------------------------------------
// Admin

export const wishlistList = registry.define({
  name: 'wishlist.list',
  surface: 'admin',
  kind: 'list',
  title: 'List wishlists',
  summary: 'Wishlists of registered customers, newest first; narrow to one customer or product.',
  input: listInput({
    customer_id: Ref.optional(),
    product_id: Ref.optional(),
  }),
  output: listOutput(WishlistSchema),
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/wishlist' },
});

export const wishlistGet = registry.define({
  name: 'wishlist.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a wishlist',
  summary: 'A wishlist with its items and their current price in the list channel.',
  input: z.object({ id: Ref }),
  output: WishlistDetailSchema,
  permissions: ['customers:read'],
  http: { method: 'GET', path: '/wishlist/{id}' },
});

// ---------------------------------------------------------------------------------------------
// Events

const EVENT = {
  emitterModule: 'F14',
  subjectType: 'wishlist',
  requiredPermission: 'customers:read',
} as const;
const ListData = z.object({
  wishlist_id: z.string(),
  customer_id: z.string().nullable(),
  channel_id: z.string(),
});
const LIST_SAMPLE = {
  wishlist_id: 'wsl_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpE',
  channel_id: 'chn_2KqX7mQ2nWc9RtYb1KzLpE',
};
const ItemData = ListData.extend({ product_id: z.string(), variant_id: z.string().nullable() });
const ITEM_SAMPLE = {
  ...LIST_SAMPLE,
  product_id: 'prd_2KqX7mQ2nWc9RtYb1KzLpE',
  variant_id: null,
};

export const wishlistCreated = eventRegistry.define({
  type: 'wishlist.created',
  ...EVENT,
  description: 'A wishlist was created (named, default or anonymous).',
  data: ListData.extend({ anonymous: z.boolean() }),
  sample: { ...LIST_SAMPLE, anonymous: false },
});

export const wishlistUpdated = eventRegistry.define({
  type: 'wishlist.updated',
  ...EVENT,
  description: 'A wishlist was renamed, changed visibility or had an item changed.',
  data: ListData.extend({ fields: z.array(z.string()) }),
  sample: { ...LIST_SAMPLE, fields: ['name'] },
});

export const wishlistShared = eventRegistry.define({
  type: 'wishlist.shared',
  ...EVENT,
  description: 'A wishlist was shared by link for the first time.',
  data: ListData,
  sample: LIST_SAMPLE,
});

export const wishlistDeleted = eventRegistry.define({
  type: 'wishlist.deleted',
  ...EVENT,
  description: 'A wishlist was deleted.',
  data: ListData,
  sample: LIST_SAMPLE,
});

export const wishlistItemAdded = eventRegistry.define({
  type: 'wishlist.item_added',
  ...EVENT,
  description: 'A product was added to a wishlist.',
  data: ItemData.extend({ added_price: Money.nullable() }),
  sample: { ...ITEM_SAMPLE, added_price: { amount: '200.00', currency: 'PLN' } },
});

export const wishlistItemRemoved = eventRegistry.define({
  type: 'wishlist.item_removed',
  ...EVENT,
  description: 'A product was removed from a wishlist.',
  data: ItemData,
  sample: ITEM_SAMPLE,
});

export const wishlistMerged = eventRegistry.define({
  type: 'wishlist.merged',
  ...EVENT,
  description: 'An anonymous wishlist was merged into the default wishlist at sign-in.',
  data: ListData.extend({
    from_anonymous: z.boolean(),
    items_moved: z.number().int(),
    items_dropped: z.number().int(),
  }),
  sample: { ...LIST_SAMPLE, from_anonymous: true, items_moved: 3, items_dropped: 0 },
});

export const wishlistItemPriceDropped = eventRegistry.define({
  type: 'wishlist.item_price_dropped',
  ...EVENT,
  description:
    'The price of a wished item fell by at least the store threshold since it was added or last alerted (F19 journeys).',
  data: ItemData.extend({
    reference_price: z.string(),
    new_price: z.string(),
    currency: z.string(),
    drop_percent: z.string(),
  }),
  sample: {
    ...ITEM_SAMPLE,
    reference_price: '200.00',
    new_price: '189.00',
    currency: 'PLN',
    drop_percent: '5.5',
  },
});
