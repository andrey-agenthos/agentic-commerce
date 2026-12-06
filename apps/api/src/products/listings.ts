import { ApiError, decodePublicId, encodePublicId, productError } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { EventContext } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { AttributeIntegration } from './attribute-integration.js';
import {
  computeVisible,
  presentProductListing,
  presentVariantListing,
  NO_VIEWER,
  type Viewer,
} from './listing-present.js';
import type { ProductDependencies } from './ports.js';
import { actorColumns, createdColumns, type ProductService } from './service.js';
import { priceLedger, type PriceLedger } from './price-ledger.js';
import { emit, invalid, Issues, writeAudit } from './support.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type ProductListingRow = schema.ProductChannelListingRow;
type VariantListingRow = schema.VariantChannelListingRow;
type Warning = { code: string; field?: string; details?: Record<string, unknown> };

export type ProductListingInput = {
  channel: string;
  is_published?: boolean | undefined;
  published_at?: string | null | undefined;
  unpublish_at?: string | null | undefined;
  visible_in_listings?: boolean | undefined;
  available_for_purchase_at?: string | null | undefined;
};
export type VariantListingInput = {
  channel: string;
  currency?: string | undefined;
  price?: string | null | undefined;
  compare_at?: string | null | undefined;
  cost?: string | null | undefined;
  discounted_price?: unknown;
  is_available_for_purchase?: boolean | undefined;
  preorder_quantity_threshold?: number | null | undefined;
  open_amount_min?: string | null | undefined;
  open_amount_max?: string | null | undefined;
};
type ListingChanges = {
  add_or_update?: readonly ProductListingInput[] | undefined;
  remove_channels?: readonly string[] | undefined;
  remove_variant_listings?: boolean | undefined;
};

const MAX_AMOUNT = 999_999_999;
const PUBLISH_FIELDS = [
  'is_published',
  'published_at',
  'unpublish_at',
  'available_for_purchase_at',
] as const;

export const viewerOf = (context: OperationContext): Viewer => ({
  includeCost: context.principal.permissions.has('products:read_cost'),
});

const SYSTEM_PRINCIPAL = { actor: { type: 'system', id: null } } as const;

/** The context of work nobody asked for: the scheduler. */
export function systemContext(requestId: string): EventContext {
  return { requestId, principal: SYSTEM_PRINCIPAL };
}

function denied(field: string, required?: string): ApiError {
  return new ApiError({
    code: 'PERMISSION_DENIED',
    field,
    ...(required === undefined ? {} : { details: { required: [required] } }),
  });
}

/**
 * Channel listings of products and variants (F07 §5.5, 5.6, 6.2, 8.1, 8.7): writes, the
 * visibility transitions and their events, and the price caches of the product listings.
 */
export function listingService(
  deps: ProductDependencies,
  service: ProductService,
  integration: AttributeIntegration,
) {
  async function channelOf(environmentId: string, ref: string, field: string) {
    const id = decodePublicId('chn', ref);
    if (!id) throw new ApiError({ code: 'NOT_FOUND', field });
    const [row] = await db
      .select({ id: schema.channel.id, currency: schema.channel.currency_code })
      .from(schema.channel)
      .where(and(eq(schema.channel.environment_id, environmentId), eq(schema.channel.id, id)))
      .limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field });
    return row;
  }

  async function decimalsOf(currency: string): Promise<number> {
    const [row] = await db
      .select({ decimals: schema.currency.decimals })
      .from(schema.currency)
      .where(eq(schema.currency.code, currency))
      .limit(1);
    return row?.decimals ?? 2;
  }

  async function freshProduct(id: string): Promise<ProductRow> {
    const [row] = await db.select().from(schema.product).where(eq(schema.product.id, id)).limit(1);
    if (!row) throw new ApiError({ code: 'NOT_FOUND' });
    return row;
  }

  // -------------------------------------------------------------------------------------------
  // Visibility (§8.1)

  /**
   * Recomputes `is_visible_cached` of the product's listings and emits `product.published` /
   * `product.unpublished` on each flip (BR-F07-13), whatever the cause.
   */
  async function refreshVisibility(
    context: EventContext,
    productId: string,
    options: {
      cause: 'edit' | 'status' | 'schedule' | 'delete' | 'restore';
      channelIds?: readonly string[];
    },
  ): Promise<number> {
    const now = deps.now();
    let product = await freshProduct(productId);
    const query = db
      .select()
      .from(schema.productChannelListing)
      .where(
        and(
          eq(schema.productChannelListing.product_id, productId),
          options.channelIds === undefined
            ? undefined
            : inArray(schema.productChannelListing.channel_id, [...options.channelIds]),
        ),
      )
      .for('update');
    const listings = await query;
    let flips = 0;
    for (const listing of listings) {
      const visible = computeVisible(product, listing, now);
      if (visible === listing.is_visible_cached) continue;
      flips += 1;
      await db
        .update(schema.productChannelListing)
        .set({ is_visible_cached: visible })
        .where(eq(schema.productChannelListing.id, listing.id));
      if (visible && product.first_published_at === null) {
        await db
          .update(schema.product)
          .set({ first_published_at: now })
          .where(eq(schema.product.id, productId));
        product = await freshProduct(productId);
      }
      await emit(context, visible ? 'product.published' : 'product.unpublished', productId, {
        channel_id: encodePublicId('chn', listing.channel_id),
        cause: options.cause,
        product: await service.snapshot(product),
      });
    }
    return flips;
  }

  /**
   * The scheduler (§8.16): flips every listing whose publish or unpublish time has passed.
   * Run inside the environment's scope; returns how many listings changed.
   */
  async function refreshDue(context: EventContext, limit = 5000): Promise<number> {
    const now = deps.now();
    const due = await db
      .select({
        product_id: schema.productChannelListing.product_id,
        channel_id: schema.productChannelListing.channel_id,
      })
      .from(schema.productChannelListing)
      .where(
        sql`(${schema.productChannelListing.is_published}
              and not ${schema.productChannelListing.is_visible_cached}
              and ${schema.productChannelListing.published_at} <= ${now})
            or (${schema.productChannelListing.is_visible_cached}
              and ${schema.productChannelListing.unpublish_at} is not null
              and ${schema.productChannelListing.unpublish_at} <= ${now})`,
      )
      .limit(limit);
    let flips = 0;
    for (const item of due) {
      flips += await refreshVisibility(context, item.product_id, {
        cause: 'schedule',
        channelIds: [item.channel_id],
      });
    }
    return flips;
  }

  // -------------------------------------------------------------------------------------------
  // Price caches (§8.7)

  async function recomputePriceCache(productId: string, channelId?: string): Promise<void> {
    const now = deps.now();
    await db.execute(sql`
      update product_channel_listing p set
        price_min_amount = x.price_min,
        price_max_amount = x.price_max,
        discounted_price_min_amount = x.discounted_min,
        discounted_price_max_amount = x.discounted_max,
        is_on_sale_cached = coalesce(x.on_sale, false),
        price_caches_updated_at = ${now}
      from product_channel_listing own
      left join lateral (
        select min(v.price_amount) as price_min,
               max(v.price_amount) as price_max,
               min(coalesce(v.discounted_price_amount, v.price_amount)) as discounted_min,
               max(coalesce(v.discounted_price_amount, v.price_amount)) as discounted_max,
               bool_or(v.discounted_price_amount < v.price_amount
                       or v.compare_at_amount > coalesce(v.discounted_price_amount, v.price_amount)) as on_sale
          from variant_channel_listing v
          join product_variant pv on pv.id = v.variant_id
         where pv.product_id = own.product_id and v.channel_id = own.channel_id
           and pv.deleted_at is null and v.price_amount is not null
           and v.is_available_for_purchase
      ) x on true
      where p.id = own.id and own.product_id = ${productId}
        ${channelId === undefined ? sql`` : sql`and own.channel_id = ${channelId}`}`);
  }

  // -------------------------------------------------------------------------------------------
  // Product listings (BR-F07-11…18)

  async function listingWarningsAudit(
    context: OperationContext,
    product: ProductRow,
    operation: string,
    detail: Record<string, unknown>,
  ) {
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'product', id: product.id, display: product.name },
      context: detail,
    });
  }

  async function emitListingUpdated(
    context: EventContext,
    productId: string,
    channelId: string,
    listing: ProductListingRow | undefined,
  ) {
    const decimals = listing ? await decimalsOf(listing.currency) : 2;
    await emit(context, 'product.channel_listing.updated', productId, {
      channel_id: encodePublicId('chn', channelId),
      cause: 'edit',
      listing: listing ? presentProductListing(listing, deps.now(), decimals) : null,
    });
  }

  async function updateProductListings(
    context: OperationContext,
    product: ProductRow,
    input: ListingChanges,
    options: { field: string; operation: string },
  ): Promise<{ warnings: Warning[]; channelIds: string[] }> {
    const environmentId = product.environment_id;
    const allowed = await deps.channels.allowed(context);
    const canPublish = context.principal.permissions.has('products:publish');
    const settings = await deps.settings.read(environmentId);
    const now = deps.now();
    const issues = new Issues();
    const touched: string[] = [];

    type Plan = {
      channelId: string;
      currency: string;
      existing: ProductListingRow | undefined;
      values: Partial<typeof schema.productChannelListing.$inferInsert>;
      publishing: boolean;
    };
    const plans: Plan[] = [];
    const items = input.add_or_update ?? [];
    for (const [index, item] of items.entries()) {
      const field = `${options.field}[${String(index)}]`;
      try {
        const channel = await channelOf(environmentId, item.channel, `${field}.channel`);
        if (allowed && !allowed.has(channel.id)) throw denied(`${field}.channel`);
        if (!canPublish && PUBLISH_FIELDS.some((key) => item[key] !== undefined)) {
          throw denied(field, 'products:publish');
        }
        const [existing] = await db
          .select()
          .from(schema.productChannelListing)
          .where(
            and(
              eq(schema.productChannelListing.product_id, product.id),
              eq(schema.productChannelListing.channel_id, channel.id),
            ),
          )
          .for('update')
          .limit(1);
        const isPublished = item.is_published ?? existing?.is_published ?? false;
        const date = (value: string | null | undefined, current: Date | null | undefined) =>
          value === undefined ? (current ?? null) : value === null ? null : new Date(value);
        let publishedAt = date(item.published_at, existing?.published_at);
        if (isPublished && publishedAt === null) publishedAt = now;
        const unpublishAt = date(item.unpublish_at, existing?.unpublish_at);
        const floor = publishedAt !== null && publishedAt > now ? publishedAt : now;
        if (unpublishAt !== null && unpublishAt <= floor) {
          throw invalid(`${field}.unpublish_at`, 'must_be_after_publication');
        }
        plans.push({
          channelId: channel.id,
          currency: channel.currency,
          existing,
          publishing: isPublished && !(existing?.is_published ?? false),
          values: {
            is_published: isPublished,
            published_at: publishedAt,
            unpublish_at: unpublishAt,
            visible_in_listings: item.visible_in_listings ?? existing?.visible_in_listings ?? true,
            available_for_purchase_at: date(
              item.available_for_purchase_at,
              existing?.available_for_purchase_at,
            ),
          },
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
      }
    }
    issues.throwIfAny();

    for (const plan of plans) {
      if (plan.publishing) {
        // BR-F07-12: the product and every purchasable variant of the channel pass the gate.
        const purchasable = await db
          .select({ id: schema.variantChannelListing.variant_id })
          .from(schema.variantChannelListing)
          .innerJoin(
            schema.productVariant,
            eq(schema.productVariant.id, schema.variantChannelListing.variant_id),
          )
          .where(
            and(
              eq(schema.productVariant.product_id, product.id),
              eq(schema.variantChannelListing.channel_id, plan.channelId),
              eq(schema.variantChannelListing.is_available_for_purchase, true),
              sql`${schema.variantChannelListing.price_amount} is not null and ${schema.productVariant.deleted_at} is null`,
            ),
          );
        await integration.publishGate(product, settings, {
          variantIds: purchasable.map((row) => row.id),
        });
      }
      if (plan.existing) {
        await db
          .update(schema.productChannelListing)
          .set({
            ...plan.values,
            version: sql`${schema.productChannelListing.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.productChannelListing.id, plan.existing.id));
      } else {
        await db.insert(schema.productChannelListing).values({
          ...plan.values,
          environment_id: environmentId,
          product_id: product.id,
          channel_id: plan.channelId,
          currency: plan.currency,
          ...createdColumns(context),
        });
      }
      touched.push(plan.channelId);
    }

    // Removals: a channel that still prices variants needs `remove_variant_listings`.
    const removed: string[] = [];
    for (const [index, ref] of (input.remove_channels ?? []).entries()) {
      const field = `remove_channels[${String(index)}]`;
      const channel = await channelOf(environmentId, ref, field);
      if (allowed && !allowed.has(channel.id)) throw denied(field);
      const [listing] = await db
        .select()
        .from(schema.productChannelListing)
        .where(
          and(
            eq(schema.productChannelListing.product_id, product.id),
            eq(schema.productChannelListing.channel_id, channel.id),
          ),
        )
        .for('update')
        .limit(1);
      if (!listing) continue;
      const [priced] = await db
        .select({ n: sql<string>`count(*)::text` })
        .from(schema.variantChannelListing)
        .where(
          and(
            eq(schema.variantChannelListing.product_channel_listing_id, listing.id),
            sql`${schema.variantChannelListing.price_amount} is not null`,
          ),
        );
      if (Number(priced?.n ?? 0) > 0 && input.remove_variant_listings !== true) {
        throw new ApiError({
          code: 'DEPENDENCY',
          field,
          details: { variant_listings: Number(priced?.n ?? 0) },
        });
      }
      if (listing.is_visible_cached) {
        await emit(context, 'product.unpublished', product.id, {
          channel_id: encodePublicId('chn', channel.id),
          cause: 'edit',
          product: await service.snapshot(await freshProduct(product.id)),
        });
      }
      const doomed = await db
        .select({ listing: schema.variantChannelListing, variant: schema.productVariant })
        .from(schema.variantChannelListing)
        .innerJoin(
          schema.productVariant,
          eq(schema.productVariant.id, schema.variantChannelListing.variant_id),
        )
        .where(eq(schema.variantChannelListing.product_channel_listing_id, listing.id));
      for (const gone of doomed) {
        await ledger.settle(context, {
          product,
          variant: gone.variant,
          channelId: channel.id,
          currency: gone.listing.currency,
          before: gone.listing,
          row: undefined,
        });
      }
      await db
        .delete(schema.productChannelListing)
        .where(eq(schema.productChannelListing.id, listing.id));
      removed.push(channel.id);
    }

    await refreshVisibility(context, product.id, { cause: 'edit', channelIds: touched });
    for (const channelId of touched) await recomputePriceCache(product.id, channelId);
    for (const channelId of touched) {
      const [row] = await db
        .select()
        .from(schema.productChannelListing)
        .where(
          and(
            eq(schema.productChannelListing.product_id, product.id),
            eq(schema.productChannelListing.channel_id, channelId),
          ),
        )
        .limit(1);
      await emitListingUpdated(context, product.id, channelId, row);
    }
    for (const channelId of removed) {
      await emitListingUpdated(context, product.id, channelId, undefined);
    }
    if (touched.length + removed.length > 0) {
      await listingWarningsAudit(context, product, options.operation, {
        channels: [...touched, ...removed].map((id) => encodePublicId('chn', id)),
      });
    }
    return { warnings: [], channelIds: [...touched, ...removed] };
  }

  // -------------------------------------------------------------------------------------------
  // Variant listings (BR-F07-15, 16, 55)

  function amount(
    raw: string | null | undefined,
    decimals: number,
    field: string,
    issues: Issues,
  ): string | null | undefined {
    if (raw === undefined || raw === null) return raw;
    const fraction = raw.split('.')[1] ?? '';
    if (fraction.length > decimals) {
      issues.add(invalid(field, 'too_many_decimals', { max_decimals: decimals }));
      return undefined;
    }
    if (Number(raw) > MAX_AMOUNT) {
      issues.add(invalid(field, 'too_large', { max: MAX_AMOUNT }));
      return undefined;
    }
    return raw;
  }

  async function updateVariantListings(
    context: OperationContext,
    product: ProductRow,
    variant: VariantRow,
    input: {
      add_or_update?: readonly VariantListingInput[] | undefined;
      remove_channels?: readonly string[] | undefined;
    },
    options: { field: string; operation: string; source?: schema.PriceSource },
  ): Promise<Warning[]> {
    const environmentId = product.environment_id;
    const allowed = await deps.channels.allowed(context);
    const canReadCost = context.principal.permissions.has('products:read_cost');
    const canPublish = context.principal.permissions.has('products:publish');
    const settings = await deps.settings.read(environmentId);
    const now = deps.now();
    const issues = new Issues();
    const warnings: Warning[] = [];

    type Plan = {
      channelId: string;
      currency: string;
      productListing: ProductListingRow;
      existing: VariantListingRow | undefined;
      values: Partial<typeof schema.variantChannelListing.$inferInsert>;
      becomesPurchasable: boolean;
    };
    const plans: Plan[] = [];
    for (const [index, item] of (input.add_or_update ?? []).entries()) {
      const field = `${options.field}[${String(index)}]`;
      try {
        const channel = await channelOf(environmentId, item.channel, `${field}.channel`);
        if (allowed && !allowed.has(channel.id)) throw denied(`${field}.channel`);
        if (item.discounted_price !== undefined) {
          throw productError('READ_ONLY_FIELD', `${field}.discounted_price`);
        }
        if (item.cost !== undefined && !canReadCost) {
          throw denied(`${field}.cost`, 'products:read_cost');
        }
        const [productListing] = await db
          .select()
          .from(schema.productChannelListing)
          .where(
            and(
              eq(schema.productChannelListing.product_id, product.id),
              eq(schema.productChannelListing.channel_id, channel.id),
            ),
          )
          .limit(1);
        if (!productListing) throw productError('PRODUCT_NOT_IN_CHANNEL', `${field}.channel`);
        if (item.currency !== undefined && item.currency !== channel.currency) {
          throw productError('CURRENCY_MISMATCH', `${field}.currency`, {
            expected: channel.currency,
          });
        }
        const decimals = await decimalsOf(channel.currency);
        const [existing] = await db
          .select()
          .from(schema.variantChannelListing)
          .where(
            and(
              eq(schema.variantChannelListing.variant_id, variant.id),
              eq(schema.variantChannelListing.channel_id, channel.id),
            ),
          )
          .for('update')
          .limit(1);

        const pick = (
          given: string | null | undefined,
          key: string,
          current: string | null | undefined,
        ): string | null => {
          const parsed = amount(given, decimals, `${field}.${key}`, issues);
          return parsed === undefined ? (given === undefined ? (current ?? null) : null) : parsed;
        };
        const price = pick(item.price, 'price', existing?.price_amount);
        const compareAt = pick(item.compare_at, 'compare_at', existing?.compare_at_amount);
        const cost = pick(item.cost, 'cost', existing?.cost_amount);
        const openMin = pick(item.open_amount_min, 'open_amount_min', existing?.open_amount_min);
        const openMax = pick(item.open_amount_max, 'open_amount_max', existing?.open_amount_max);
        const isAvailable =
          item.is_available_for_purchase ?? existing?.is_available_for_purchase ?? true;

        if (!variant.is_open_amount && (openMin !== null || openMax !== null)) {
          throw invalid(`${field}.open_amount_min`, 'not_an_open_amount_variant');
        }
        if (openMin !== null && Number(openMin) <= 0) {
          throw invalid(`${field}.open_amount_min`, 'must_be_positive');
        }
        if (openMin !== null && openMax !== null && Number(openMax) < Number(openMin)) {
          throw invalid(`${field}.open_amount_max`, 'below_minimum');
        }
        if (price !== null && openMin !== null && Number(price) < Number(openMin)) {
          throw invalid(`${field}.price`, 'outside_open_amount_bounds');
        }
        if (price !== null && openMax !== null && Number(price) > Number(openMax)) {
          throw invalid(`${field}.price`, 'outside_open_amount_bounds');
        }
        const purchasableAfter = price !== null && isAvailable;
        if (variant.is_open_amount && purchasableAfter && (openMin === null || openMax === null)) {
          throw productError('CUSTOM_AMOUNT_BOUNDS_REQUIRED', `${field}.open_amount_min`);
        }
        if (price !== null && compareAt !== null && Number(compareAt) <= Number(price)) {
          warnings.push({ code: 'COMPARE_AT_NOT_HIGHER', field: `${field}.compare_at` });
        }
        const wasPurchasable =
          (existing?.price_amount ?? null) !== null && existing?.is_available_for_purchase === true;
        const becomesPurchasable = purchasableAfter && !wasPurchasable;
        if (becomesPurchasable && productListing.is_visible_cached && !canPublish) {
          throw denied(field, 'products:publish');
        }
        const priceChanged = (existing?.price_amount ?? null) !== price;
        const priceNumber = price === null ? null : Number(price);
        // BR-F07-36: a promotion price at or above a new base price makes no sense.
        const staleDiscount =
          (existing?.discounted_price_amount ?? null) !== null &&
          (priceNumber === null || Number(existing?.discounted_price_amount) >= priceNumber);
        plans.push({
          channelId: channel.id,
          currency: channel.currency,
          productListing,
          existing,
          becomesPurchasable,
          values: {
            price_amount: price,
            compare_at_amount: compareAt,
            cost_amount: cost,
            is_available_for_purchase: isAvailable,
            preorder_quantity_threshold:
              item.preorder_quantity_threshold === undefined
                ? (existing?.preorder_quantity_threshold ?? null)
                : item.preorder_quantity_threshold,
            open_amount_min: openMin,
            open_amount_max: openMax,
            ...(priceChanged ? { price_updated_at: now } : {}),
            ...(priceChanged && staleDiscount
              ? { discounted_price_amount: null, discount_promotion_id: null }
              : {}),
          },
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
      }
    }
    issues.throwIfAny();

    const touched: string[] = [];
    for (const plan of plans) {
      if (plan.becomesPurchasable) {
        await integration.publishGate(product, settings, {
          variantIds: [variant.id],
          skipProduct: !plan.productListing.is_published,
        });
      }
      if (plan.existing) {
        await db
          .update(schema.variantChannelListing)
          .set({
            ...plan.values,
            version: sql`${schema.variantChannelListing.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.variantChannelListing.id, plan.existing.id));
      } else {
        await db.insert(schema.variantChannelListing).values({
          ...plan.values,
          environment_id: environmentId,
          variant_id: variant.id,
          channel_id: plan.channelId,
          product_channel_listing_id: plan.productListing.id,
          currency: plan.currency,
          ...(plan.values.price_amount === null || plan.values.price_amount === undefined
            ? {}
            : { price_updated_at: now }),
          ...createdColumns(context),
        });
      }
      const [written] = await db
        .select()
        .from(schema.variantChannelListing)
        .where(
          and(
            eq(schema.variantChannelListing.variant_id, variant.id),
            eq(schema.variantChannelListing.channel_id, plan.channelId),
          ),
        )
        .limit(1);
      const settled = await ledger.settle(context, {
        product,
        variant,
        channelId: plan.channelId,
        currency: plan.currency,
        before: plan.existing,
        row: written,
        ...(options.source ? { source: options.source } : {}),
      });
      if (settled.compareAtAbovePrior) {
        warnings.push({
          code: 'OMNIBUS_COMPARE_AT_ABOVE_PRIOR',
          field: `${options.field}.compare_at`,
        });
      }
      touched.push(plan.channelId);
    }

    const removed: string[] = [];
    for (const [index, ref] of (input.remove_channels ?? []).entries()) {
      const field = `remove_channels[${String(index)}]`;
      const channel = await channelOf(environmentId, ref, field);
      if (allowed && !allowed.has(channel.id)) throw denied(field);
      const gone = await db
        .delete(schema.variantChannelListing)
        .where(
          and(
            eq(schema.variantChannelListing.variant_id, variant.id),
            eq(schema.variantChannelListing.channel_id, channel.id),
          ),
        )
        .returning();
      for (const before of gone) {
        await ledger.settle(context, {
          product,
          variant,
          channelId: channel.id,
          currency: before.currency,
          before,
          row: undefined,
        });
      }
      if (gone.length > 0) removed.push(channel.id);
    }

    for (const channelId of [...touched, ...removed]) {
      await recomputePriceCache(product.id, channelId);
    }
    const state = await db
      .select()
      .from(schema.productChannelListing)
      .where(eq(schema.productChannelListing.product_id, product.id));
    for (const channelId of touched) {
      const [row] = await db
        .select()
        .from(schema.variantChannelListing)
        .where(
          and(
            eq(schema.variantChannelListing.variant_id, variant.id),
            eq(schema.variantChannelListing.channel_id, channelId),
          ),
        )
        .limit(1);
      await emit(context, 'variant.channel_listing.updated', variant.id, {
        channel_id: encodePublicId('chn', channelId),
        product_id: encodePublicId('prd', product.id),
        listing: row
          ? presentVariantListing(row, {
              variant,
              productListing: state.find((candidate) => candidate.channel_id === channelId),
              now,
              decimals: await decimalsOf(row.currency),
              viewer: NO_VIEWER,
            })
          : null,
      });
    }
    for (const channelId of removed) {
      await emit(context, 'variant.channel_listing.updated', variant.id, {
        channel_id: encodePublicId('chn', channelId),
        product_id: encodePublicId('prd', product.id),
        listing: null,
      });
    }
    if (touched.length + removed.length > 0) {
      await writeAudit(deps.audit, context, {
        operation: options.operation,
        action: 'update',
        resource: {
          type: 'product_variant',
          id: variant.id,
          display: variant.sku ?? product.name,
          parent: { type: 'product', id: product.id },
        },
        context: {
          channels: [...touched, ...removed].map((id) => encodePublicId('chn', id)),
        },
      });
    }
    return warnings;
  }

  const ledger: PriceLedger = priceLedger(deps, { decimalsOf, recomputePriceCache });

  return {
    refreshVisibility,
    refreshDue,
    recomputePriceCache,
    updateProductListings,
    updateVariantListings,
    ledger,
  };
}
export type ListingService = ReturnType<typeof listingService>;
