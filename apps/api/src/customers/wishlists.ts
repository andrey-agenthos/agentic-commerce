import { createHash, randomBytes, randomInt } from 'node:crypto';
import {
  ApiError,
  customerError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type Wishlist,
  type WishlistDetail,
  type WishlistItem,
  type storefrontWishlistCreate,
  type storefrontWishlistCreateAnonymous,
  type storefrontWishlistDelete,
  type storefrontWishlistGet,
  type storefrontWishlistGetShared,
  type storefrontWishlistItemAdd,
  type storefrontWishlistItemRemove,
  type storefrontWishlistItemUpdate,
  type storefrontWishlistList,
  type storefrontWishlistRotateShareToken,
  type storefrontWishlistUpdate,
  type wishlistGet,
  type wishlistList,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, type EventContext } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { formatDecimal, parseDecimal } from '../shipping/money.js';
import { loadAccountSettings } from './account-settings.js';
import type { CustomerDependencies } from './ports.js';

// F14 §5.12–5.13, §8.10, §9.4, §9.7 wishlists (slice F14.11).

type Row = typeof schema.wishlist.$inferSelect;
type ItemRow = typeof schema.wishlistItem.$inferSelect;

/** BR-F14 §5.13: at most 500 items per list. */
export const WISHLIST_ITEM_LIMIT = 500;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

const wsl = (id: string) => encodePublicId('wsl', id);
const wli = (id: string) => encodePublicId('wli', id);
export const hashWishlistToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const newAnonymousToken = () => randomBytes(24).toString('base64url');
const newShareToken = () => Array.from({ length: 22 }, () => BASE62[randomInt(62)]).join('');
const iso = (value: Date | string) => new Date(value).toISOString();

// ---------------------------------------------------------------------------------------------
// F07 facts a wishlist shows (read-only port, like the other modules' catalog ports)

export type WishedProduct = {
  name: string;
  /** Published in the channel. */
  available: boolean;
  /** Effective price (after catalogue promotions) of each live variant in the channel. */
  variants: Map<string, { price: string | null; purchasable: boolean }>;
};

export interface WishlistCatalog {
  products(productIds: readonly string[], channelId: string): Promise<Map<string, WishedProduct>>;
  currency(channelId: string): Promise<string | null>;
}

export class DbWishlistCatalog implements WishlistCatalog {
  async products(
    productIds: readonly string[],
    channelId: string,
  ): Promise<Map<string, WishedProduct>> {
    const out = new Map<string, WishedProduct>();
    if (productIds.length === 0) return out;
    const ids = sql.join(
      [...new Set(productIds)].map((id) => sql`${id}::uuid`),
      sql`, `,
    );
    const products = await db.execute<{ id: string; name: string; published: boolean | null }>(sql`
      select p.id, p.name, pcl.is_published as published
      from product p
      left join product_channel_listing pcl on pcl.product_id = p.id and pcl.channel_id = ${channelId}
      where p.id in (${ids}) and p.deleted_at is null`);
    for (const row of products.rows) {
      out.set(row.id, {
        name: row.name,
        available: row.published === true,
        variants: new Map(),
      });
    }
    const variants = await db.execute<{
      id: string;
      product_id: string;
      price: string | null;
      purchasable: boolean | null;
    }>(sql`
      select v.id, v.product_id, coalesce(vcl.discounted_price_amount, vcl.price_amount)::text as price,
             vcl.is_available_for_purchase as purchasable
      from product_variant v
      left join variant_channel_listing vcl on vcl.variant_id = v.id and vcl.channel_id = ${channelId}
      where v.product_id in (${ids}) and v.deleted_at is null`);
    for (const row of variants.rows) {
      out.get(row.product_id)?.variants.set(row.id, {
        price: row.price,
        purchasable: row.purchasable === true,
      });
    }
    return out;
  }

  async currency(channelId: string): Promise<string | null> {
    const [row] = await db
      .select({ currency: schema.channel.currency_code })
      .from(schema.channel)
      .where(sql`${schema.channel.id} = ${channelId}`)
      .limit(1);
    return row?.currency ?? null;
  }
}

/** The price of an item: its variant's, or the lowest of the product's variants (BR-F14-52). */
function priceOf(product: WishedProduct | undefined, variantId: string | null): string | null {
  if (!product) return null;
  if (variantId !== null) return product.variants.get(variantId)?.price ?? null;
  let low: bigint | null = null;
  for (const variant of product.variants.values()) {
    if (variant.price === null) continue;
    const value = parseDecimal(variant.price);
    if (low === null || value < low) low = value;
  }
  return low === null ? null : formatDecimal(low, 4);
}

const money = (amount: string | null, currency: string | null) =>
  amount === null || currency === null
    ? null
    : { amount: formatDecimal(parseDecimal(amount), 2), currency };

// ---------------------------------------------------------------------------------------------

export function wishlistHandlers(
  deps: CustomerDependencies & { wishlistCatalog?: WishlistCatalog },
) {
  const catalog = deps.wishlistCatalog ?? new DbWishlistCatalog();

  function present(row: Row): Wishlist {
    return {
      id: wsl(row.id),
      customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
      channel_id: encodePublicId('chn', row.channel_id),
      name: row.name,
      description: row.description,
      is_default: row.is_default,
      visibility: row.visibility,
      share_token: row.share_token,
      item_count: row.item_count,
      expires_at: row.expires_at ? iso(row.expires_at) : null,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  }

  async function itemsOf(row: Row): Promise<WishlistItem[]> {
    const items = await db
      .select()
      .from(schema.wishlistItem)
      .where(sql`${schema.wishlistItem.wishlist_id} = ${row.id}`)
      .orderBy(schema.wishlistItem.sort, schema.wishlistItem.added_at, schema.wishlistItem.id);
    const products = await catalog.products(
      items.map((item) => item.product_id),
      row.channel_id,
    );
    const currency = await catalog.currency(row.channel_id);
    return items.map((item) => {
      const product = products.get(item.product_id);
      const price = priceOf(product, item.variant_id);
      const dropped =
        price !== null &&
        item.added_price_amount !== null &&
        parseDecimal(price) < parseDecimal(item.added_price_amount);
      const variant = item.variant_id ? product?.variants.get(item.variant_id) : undefined;
      return {
        id: wli(item.id),
        product_id: encodePublicId('prd', item.product_id),
        variant_id: item.variant_id ? encodePublicId('var', item.variant_id) : null,
        product_name: product?.name ?? '',
        quantity: item.quantity,
        note: item.note,
        added_price: money(item.added_price_amount, item.added_price_currency),
        price: money(price, currency),
        price_dropped: dropped,
        is_available:
          (product?.available ?? false) &&
          (item.variant_id === null || variant?.purchasable === true),
        metadata: item.metadata,
        added_at: iso(item.added_at),
      };
    });
  }

  async function detail(row: Row): Promise<WishlistDetail> {
    return { ...present(row), items: await itemsOf(row) };
  }

  async function byId(id: string): Promise<Row | undefined> {
    const [row] = await db
      .select()
      .from(schema.wishlist)
      .where(sql`${schema.wishlist.id} = ${id}`)
      .limit(1);
    return row;
  }

  async function anonymousList(token: string): Promise<Row | undefined> {
    const [row] = await db
      .select()
      .from(schema.wishlist)
      .where(
        sql`${schema.wishlist.anonymous_token_hash} = ${hashWishlistToken(token)} and (${schema.wishlist.expires_at} is null or ${schema.wishlist.expires_at} > now())`,
      )
      .limit(1);
    return row;
  }

  /** A list of the shopper of the request, or the anonymous list of `token`; NOT_FOUND otherwise. */
  async function owned(
    context: OperationContext,
    ref: string,
    token: string | undefined,
    field = 'id',
  ): Promise<Row> {
    const id = decodePublicId('wsl', ref);
    const row = id === undefined ? undefined : await byId(id);
    if (!row) throw notFound(field);
    if (row.customer_id !== null) {
      if (context.customer?.customerId !== row.customer_id) throw notFound(field);
      return row;
    }
    if (token === undefined || row.anonymous_token_hash !== hashWishlistToken(token)) {
      throw notFound(field);
    }
    if (row.expires_at && row.expires_at <= new Date()) throw notFound(field);
    return row;
  }

  function shopper(context: OperationContext): string {
    const customerId = context.customer?.customerId;
    if (!customerId) throw customerError('CUSTOMER_TOKEN_INVALID');
    return customerId;
  }

  async function channelId(ref: string | undefined): Promise<string> {
    if (ref === undefined) throw new ApiError({ code: 'REQUIRED', field: 'channel' });
    const channel = await deps.references.channelLinks(ref);
    if (!channel) throw notFound('channel');
    return channel.id;
  }

  /** Touches the list; an anonymous list's expiry moves with its activity. */
  async function touch(row: Row, context: OperationContext, changes: Partial<Row> = {}) {
    const settings = await loadAccountSettings(environmentOf(context).id);
    const expires =
      row.customer_id === null
        ? new Date(Date.now() + settings.anonymous_wishlist_ttl_days * 86_400_000)
        : null;
    const [updated] = await db
      .update(schema.wishlist)
      .set({
        ...changes,
        last_activity_at: new Date(),
        expires_at: expires,
        version: sql`${schema.wishlist.version} + 1`,
      })
      .where(sql`${schema.wishlist.id} = ${row.id}`)
      .returning();
    return updated ?? row;
  }

  async function insertList(
    context: EventContext & OperationContext,
    values: {
      customerId: string | null;
      tokenHash: string | null;
      channelId: string;
      name?: string;
      description?: string | null;
      isDefault?: boolean;
      visibility?: Row['visibility'];
    },
  ): Promise<Row> {
    const settings = await loadAccountSettings(environmentOf(context).id);
    if (values.customerId !== null) {
      const [count] = (
        await db.execute<{ n: number }>(
          sql`select count(*)::int as n from wishlist where customer_id = ${values.customerId}`,
        )
      ).rows;
      if ((count?.n ?? 0) >= settings.max_wishlists_per_customer) {
        throw customerError('WISHLIST_LIMIT');
      }
    }
    const visibility = values.visibility ?? 'private';
    const [row] = await db
      .insert(schema.wishlist)
      .values({
        environment_id: environmentOf(context).id,
        customer_id: values.customerId,
        anonymous_token_hash: values.tokenHash,
        channel_id: values.channelId,
        ...(values.name === undefined ? {} : { name: values.name }),
        description: values.description ?? null,
        is_default: values.isDefault ?? false,
        visibility,
        share_token: visibility === 'private' ? null : newShareToken(),
        expires_at:
          values.customerId === null
            ? new Date(Date.now() + settings.anonymous_wishlist_ttl_days * 86_400_000)
            : null,
      })
      .returning();
    const created = row as Row;
    await emit(context, 'wishlist.created', created.id, {
      ...eventList(created),
      anonymous: created.customer_id === null,
    });
    return created;
  }

  function eventList(row: Row) {
    return {
      wishlist_id: wsl(row.id),
      customer_id: row.customer_id ? encodePublicId('cus', row.customer_id) : null,
      channel_id: encodePublicId('chn', row.channel_id),
    };
  }

  async function defaultList(
    context: OperationContext,
    customerId: string,
    channel: string | undefined,
  ): Promise<Row> {
    const [row] = await db
      .select()
      .from(schema.wishlist)
      .where(sql`${schema.wishlist.customer_id} = ${customerId} and ${schema.wishlist.is_default}`)
      .limit(1);
    if (row) return row;
    return insertList(context, {
      customerId,
      tokenHash: null,
      channelId: await channelId(channel),
      isDefault: true,
    });
  }

  async function itemOf(row: Row, ref: string): Promise<ItemRow> {
    const id = decodePublicId('wli', ref);
    const [item] =
      id === undefined
        ? []
        : await db
            .select()
            .from(schema.wishlistItem)
            .where(
              sql`${schema.wishlistItem.id} = ${id} and ${schema.wishlistItem.wishlist_id} = ${row.id}`,
            )
            .limit(1);
    if (!item) throw notFound('item_id');
    return item;
  }

  async function recount(row: Row): Promise<void> {
    await db.execute(sql`
      update wishlist set item_count = (select count(*) from wishlist_item where wishlist_id = ${row.id})
      where id = ${row.id}`);
  }

  async function reload(row: Row): Promise<Row> {
    return (await byId(row.id)) ?? row;
  }

  // -------------------------------------------------------------------------------------------
  // Storefront

  const list = (async (_input, context) => {
    const customerId = shopper(context);
    const rows = await db
      .select()
      .from(schema.wishlist)
      .where(sql`${schema.wishlist.customer_id} = ${customerId}`)
      .orderBy(sql`${schema.wishlist.is_default} desc`, schema.wishlist.created_at);
    return { items: rows.map(present) };
  }) satisfies OperationHandler<typeof storefrontWishlistList>;

  const get = (async (input, context) =>
    detail(await owned(context, input.id, input.anonymous_token))) satisfies OperationHandler<
    typeof storefrontWishlistGet
  >;

  const create = (async (input, context) => {
    const customerId = shopper(context);
    const row = await insertList(context, {
      customerId,
      tokenHash: null,
      channelId: await channelId(input.channel),
      name: input.name,
      description: input.description ?? null,
      visibility: input.visibility,
    });
    return detail(row);
  }) satisfies OperationHandler<typeof storefrontWishlistCreate>;

  const createAnonymous = (async (input, context) => {
    const token = newAnonymousToken();
    const row = await insertList(context, {
      customerId: null,
      tokenHash: hashWishlistToken(token),
      channelId: await channelId(input.channel),
    });
    return { wishlist: await detail(row), anonymous_token: token };
  }) satisfies OperationHandler<typeof storefrontWishlistCreateAnonymous>;

  const update = (async (input, context) => {
    const row = await owned(context, input.id, input.anonymous_token);
    const changes: Partial<Row> = {};
    const fields: string[] = [];
    if (input.name !== undefined && input.name !== row.name) {
      changes.name = input.name;
      fields.push('name');
    }
    if (input.description !== undefined && input.description !== row.description) {
      changes.description = input.description;
      fields.push('description');
    }
    let shared = false;
    if (input.visibility !== undefined && input.visibility !== row.visibility) {
      if (row.customer_id === null && input.visibility !== 'private') {
        throw new ApiError({
          code: 'INVALID',
          field: 'visibility',
          details: { reason: 'anonymous_private_only' },
        });
      }
      changes.visibility = input.visibility;
      changes.share_token = input.visibility === 'private' ? null : newShareToken();
      shared = row.visibility === 'private' && input.visibility !== 'private';
      fields.push('visibility');
    }
    const updated = fields.length > 0 ? await touch(row, context, changes) : row;
    if (fields.length > 0) {
      await emit(context, 'wishlist.updated', row.id, { ...eventList(updated), fields });
    }
    if (shared) await emit(context, 'wishlist.shared', row.id, eventList(updated));
    return detail(updated);
  }) satisfies OperationHandler<typeof storefrontWishlistUpdate>;

  const remove = (async (input, context) => {
    const row = await owned(context, input.id, input.anonymous_token);
    await db.delete(schema.wishlist).where(sql`${schema.wishlist.id} = ${row.id}`);
    await emit(context, 'wishlist.deleted', row.id, eventList(row));
    return { deleted: true as const };
  }) satisfies OperationHandler<typeof storefrontWishlistDelete>;

  const itemAdd = (async (input, context) => {
    let token: string | null = null;
    let row: Row;
    if (input.wishlist_id !== undefined) {
      row = await owned(context, input.wishlist_id, input.anonymous_token, 'wishlist_id');
    } else if (context.customer) {
      row = await defaultList(context, context.customer.customerId, input.channel);
    } else if (input.anonymous_token !== undefined) {
      const found = await anonymousList(input.anonymous_token);
      if (!found) throw notFound('anonymous_token');
      row = found;
    } else {
      token = newAnonymousToken();
      row = await insertList(context, {
        customerId: null,
        tokenHash: hashWishlistToken(token),
        channelId: await channelId(input.channel),
      });
    }
    const productId = decodePublicId('prd', input.product_id);
    const product =
      productId === undefined
        ? undefined
        : (await catalog.products([productId], row.channel_id)).get(productId);
    if (!product?.available || productId === undefined) {
      throw customerError('PRODUCT_NOT_AVAILABLE', 'product_id');
    }
    let variantId: string | null = null;
    if (input.variant_id !== undefined) {
      variantId = decodePublicId('var', input.variant_id) ?? null;
      if (variantId === null || !product.variants.has(variantId)) {
        throw customerError('INVALID_VARIANT', 'variant_id');
      }
    }
    const [existing] = await db
      .select()
      .from(schema.wishlistItem)
      .where(
        sql`${schema.wishlistItem.wishlist_id} = ${row.id} and ${schema.wishlistItem.product_id} = ${productId}
          and ${schema.wishlistItem.variant_id} is not distinct from ${variantId}::uuid`,
      )
      .limit(1);
    if (existing) {
      await db
        .update(schema.wishlistItem)
        .set({
          ...(input.quantity === undefined ? {} : { quantity: input.quantity }),
          ...(input.note === undefined ? {} : { note: input.note }),
          ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
        })
        .where(sql`${schema.wishlistItem.id} = ${existing.id}`);
    } else {
      if (row.item_count >= WISHLIST_ITEM_LIMIT) throw customerError('ITEM_LIMIT');
      const price = priceOf(product, variantId);
      const currency = await catalog.currency(row.channel_id);
      await db.insert(schema.wishlistItem).values({
        environment_id: environmentOf(context).id,
        wishlist_id: row.id,
        product_id: productId,
        variant_id: variantId,
        quantity: input.quantity ?? 1,
        note: input.note ?? null,
        metadata: input.metadata ?? {},
        added_price_amount: price,
        added_price_currency: price === null ? null : currency,
        added_channel_id: row.channel_id,
        lowest_seen_price_amount: price,
        sort: row.item_count,
      });
      await recount(row);
      await emit(context, 'wishlist.item_added', row.id, {
        ...eventList(row),
        product_id: encodePublicId('prd', productId),
        variant_id: variantId ? encodePublicId('var', variantId) : null,
        added_price: money(price, currency),
      });
    }
    const updated = await touch(await reload(row), context);
    return { wishlist: await detail(updated), anonymous_token: token };
  }) satisfies OperationHandler<typeof storefrontWishlistItemAdd>;

  const itemUpdate = (async (input, context) => {
    const row = await owned(context, input.id, input.anonymous_token);
    const item = await itemOf(row, input.item_id);
    const changes: Partial<ItemRow> = {};
    if (input.quantity !== undefined) changes.quantity = input.quantity;
    if (input.note !== undefined) changes.note = input.note;
    if (input.variant_id !== undefined) {
      if (input.variant_id === null) {
        changes.variant_id = null;
      } else {
        const variantId = decodePublicId('var', input.variant_id);
        const product = (await catalog.products([item.product_id], row.channel_id)).get(
          item.product_id,
        );
        if (variantId === undefined || !product?.variants.has(variantId)) {
          throw customerError('INVALID_VARIANT', 'variant_id');
        }
        changes.variant_id = variantId;
      }
    }
    if (Object.keys(changes).length > 0) {
      await db
        .update(schema.wishlistItem)
        .set(changes)
        .where(sql`${schema.wishlistItem.id} = ${item.id}`);
      await emit(context, 'wishlist.updated', row.id, {
        ...eventList(row),
        fields: Object.keys(changes).map((name) => `items.${name}`),
      });
    }
    return detail(await touch(row, context));
  }) satisfies OperationHandler<typeof storefrontWishlistItemUpdate>;

  const itemRemove = (async (input, context) => {
    const row = await owned(context, input.id, input.anonymous_token);
    const item = await itemOf(row, input.item_id);
    await db.delete(schema.wishlistItem).where(sql`${schema.wishlistItem.id} = ${item.id}`);
    await recount(row);
    await emit(context, 'wishlist.item_removed', row.id, {
      ...eventList(row),
      product_id: encodePublicId('prd', item.product_id),
      variant_id: item.variant_id ? encodePublicId('var', item.variant_id) : null,
    });
    return detail(await touch(await reload(row), context));
  }) satisfies OperationHandler<typeof storefrontWishlistItemRemove>;

  const rotateShareToken = (async (input, context) => {
    shopper(context);
    const row = await owned(context, input.id, undefined);
    if (row.visibility === 'private') {
      throw new ApiError({ code: 'INVALID', field: 'id', details: { reason: 'not_shared' } });
    }
    const updated = await touch(row, context, { share_token: newShareToken() });
    await emit(context, 'wishlist.updated', row.id, {
      ...eventList(updated),
      fields: ['share_token'],
    });
    return detail(updated);
  }) satisfies OperationHandler<typeof storefrontWishlistRotateShareToken>;

  const getShared = (async (input) => {
    const [row] = await db
      .select()
      .from(schema.wishlist)
      .where(
        sql`${schema.wishlist.share_token} = ${input.share_token} and ${schema.wishlist.visibility} <> 'private'`,
      )
      .limit(1);
    if (!row) throw notFound('share_token');
    const [owner] = row.customer_id
      ? await db
          .select({ first_name: schema.customer.first_name })
          .from(schema.customer)
          .where(sql`${schema.customer.id} = ${row.customer_id}`)
          .limit(1)
      : [];
    return {
      name: row.name,
      description: row.description,
      owner_first_name: owner?.first_name ?? null,
      items: await itemsOf(row),
    };
  }) satisfies OperationHandler<typeof storefrontWishlistGetShared>;

  // -------------------------------------------------------------------------------------------
  // Admin

  const SORT: SortColumns = { id: sql`w.id`, created_at: sql`w.created_at` };

  const adminList = (async (input, context) => {
    const resolved = resolveList(input, {
      sortable: ['created_at'],
      defaultSort: [{ field: 'created_at', direction: 'desc' }],
    });
    const customerId = input.customer_id ? decodePublicId('cus', input.customer_id) : undefined;
    const productId = input.product_id ? decodePublicId('prd', input.product_id) : undefined;
    if (input.customer_id && !customerId) throw notFound('customer_id');
    if (input.product_id && !productId) throw notFound('product_id');
    const cursorQuery = {
      op: 'wishlist.list',
      filter: { customer: customerId ?? null, product: productId ?? null },
      sort: resolved.sort,
    };
    const after = resolved.after ? context.cursors.verify(resolved.after, cursorQuery) : undefined;
    const found = await db.execute<{ id: string; created_at: Date }>(sql`
      select w.id, w.created_at from wishlist w
      where w.customer_id is not null
        ${customerId ? sql`and w.customer_id = ${customerId}` : sql``}
        ${productId ? sql`and exists (select 1 from wishlist_item i where i.wishlist_id = w.id and i.product_id = ${productId})` : sql``}
        ${after ? sql`and ${keysetWhere(resolved.sort, after, SORT)}` : sql``}
      order by ${orderBy(resolved.sort, SORT)}
      limit ${resolved.first + 1}`);
    const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
    const ids = page.items.map((row) => row.id);
    const rows = ids.length
      ? await db
          .select()
          .from(schema.wishlist)
          .where(
            sql`${schema.wishlist.id} in (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
      : [];
    const byKey = new Map(rows.map((row) => [row.id, row]));
    return {
      items: ids.flatMap((id) => {
        const row = byKey.get(id);
        return row ? [present(row)] : [];
      }),
      page_info: page.page_info,
    };
  }) satisfies OperationHandler<typeof wishlistList>;

  const adminGet = (async (input) => {
    const id = decodePublicId('wsl', input.id);
    const row = id === undefined ? undefined : await byId(id);
    if (!row || row.customer_id === null) throw notFound('id');
    return detail(row);
  }) satisfies OperationHandler<typeof wishlistGet>;

  /**
   * F14 §8.10: merges the anonymous list of `token` into the customer's default list at sign-in
   * (overlapping items keep the larger quantity and the earlier add), then deletes it.
   */
  async function mergeAnonymous(
    context: OperationContext,
    customerId: string,
    token: string | undefined,
  ): Promise<{ wishlist_id: string; items_moved: number; items_dropped: number } | null> {
    if (token === undefined) return null;
    const anonymous = await anonymousList(token);
    if (!anonymous) return null;
    const target = await defaultList(
      context,
      customerId,
      encodePublicId('chn', anonymous.channel_id),
    );
    const items = await db
      .select()
      .from(schema.wishlistItem)
      .where(sql`${schema.wishlistItem.wishlist_id} = ${anonymous.id}`)
      .orderBy(schema.wishlistItem.sort, schema.wishlistItem.added_at);
    let moved = 0;
    let dropped = 0;
    let count = (await reload(target)).item_count;
    for (const item of items) {
      const [existing] = await db
        .select()
        .from(schema.wishlistItem)
        .where(
          sql`${schema.wishlistItem.wishlist_id} = ${target.id} and ${schema.wishlistItem.product_id} = ${item.product_id}
            and ${schema.wishlistItem.variant_id} is not distinct from ${item.variant_id}::uuid`,
        )
        .limit(1);
      if (existing) {
        await db
          .update(schema.wishlistItem)
          .set({
            quantity: Math.max(existing.quantity, item.quantity),
            added_at: existing.added_at < item.added_at ? existing.added_at : item.added_at,
            ...(existing.added_price_amount === null
              ? {
                  added_price_amount: item.added_price_amount,
                  added_price_currency: item.added_price_currency,
                }
              : {}),
          })
          .where(sql`${schema.wishlistItem.id} = ${existing.id}`);
        moved += 1;
      } else if (count < WISHLIST_ITEM_LIMIT) {
        await db
          .update(schema.wishlistItem)
          .set({ wishlist_id: target.id, sort: count })
          .where(sql`${schema.wishlistItem.id} = ${item.id}`);
        count += 1;
        moved += 1;
      } else {
        dropped += 1;
      }
    }
    await db.delete(schema.wishlist).where(sql`${schema.wishlist.id} = ${anonymous.id}`);
    await recount(target);
    const merged = await touch(await reload(target), context);
    await emit(context, 'wishlist.merged', target.id, {
      ...eventList(merged),
      from_anonymous: true,
      items_moved: moved,
      items_dropped: dropped,
    });
    return { wishlist_id: wsl(target.id), items_moved: moved, items_dropped: dropped };
  }

  return {
    list,
    get,
    create,
    createAnonymous,
    update,
    remove,
    itemAdd,
    itemUpdate,
    itemRemove,
    rotateShareToken,
    getShared,
    adminList,
    adminGet,
    mergeAnonymous,
  };
}
