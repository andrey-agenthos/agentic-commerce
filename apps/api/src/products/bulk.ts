import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type BulkUpdateOperation,
  type CatalogBulkResult,
  type productBulkCreate,
  type productBulkDelete,
  type productBulkPublish,
  type productBulkUnpublish,
  type productBulkUpdate,
  type productPurge,
  type productUpdate as productUpdateOperation,
  type variantBulkCreate,
  type variantBulkDelete,
  type variantBulkUpdate,
  type variantChannelListingBulkUpdate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { ListingService } from './listings.js';
import { MEMBERSHIP_PERMISSIONS, type ProductDependencies } from './ports.js';
import type { ProductHandlers } from './product.handlers.js';
import type { VariantHandlers } from './variant.handlers.js';
import { emit, environmentOf, findProduct, findVariant, invalid, writeAudit } from './support.js';

type ItemError = {
  code: string;
  field?: string;
  message?: string;
  details?: Record<string, unknown>;
};
type Policy = 'reject_everything' | 'reject_failed_rows' | 'ignore_failed';

/** Thrown at the end of a dry run so the savepoint of the item rolls back. */
class DryRun<T> extends Error {
  constructor(readonly value: T) {
    super('dry run');
  }
}

const first = (error: ApiError): ItemError => {
  const item = error.items[0];
  return {
    code: item?.code ?? 'INTERNAL',
    ...(item?.field === undefined ? {} : { field: item.field }),
    ...(item?.message === undefined ? {} : { message: item.message }),
    ...(item?.details === undefined ? {} : { details: item.details }),
  };
};

/** `ADJUST_PRICE_ROUNDING` (§8.19) applied to a number, then cut to the currency's decimals. */
export function roundPrice(value: number, rounding: string, decimals: number): number {
  const clean = Math.max(0, value);
  const nearest = (fraction: number) => Math.max(0, Math.round(clean - fraction) + fraction);
  let out: number;
  switch (rounding) {
    case 'x.99':
      out = nearest(0.99);
      break;
    case 'x.95':
      out = nearest(0.95);
      break;
    case 'x.00':
      out = Math.round(clean);
      break;
    case 'nearest_0.05':
      out = Math.round(clean / 0.05) * 0.05;
      break;
    default:
      out = clean;
  }
  return Number(out.toFixed(decimals));
}

/** The new amount of `adjust_price` for one current amount. */
export function adjustedAmount(
  current: number,
  mode: 'percent' | 'fixed' | 'set',
  value: number,
): number {
  if (mode === 'percent') return current * (1 + value / 100);
  if (mode === 'fixed') return current + value;
  return value;
}

/**
 * F07.9 bulk operations (§8.19): each item goes through the handler of the single-item operation
 * in its own savepoint, so the rules are the same. `reject_everything` lets the first failure
 * roll the request back; the other policies report failures per item.
 */
export function bulkHandlers(
  deps: ProductDependencies,
  p: ProductHandlers,
  v: VariantHandlers,
  listings: ListingService,
) {
  async function run<T>(
    items: readonly T[],
    options: { policy: Policy; dryRun?: boolean },
    idOf: (item: T, index: number) => string,
    // eslint-disable-next-line @typescript-eslint/no-invalid-void-type -- handlers may return nothing
    fn: (item: T, index: number) => Promise<{ created?: string } | void>,
  ): Promise<CatalogBulkResult> {
    const results: CatalogBulkResult['results'] = [];
    for (const [index, item] of items.entries()) {
      const id = idOf(item, index);
      try {
        let created: string | undefined;
        if (options.dryRun) {
          try {
            await db.transaction(async () => {
              await fn(item, index);
              throw new DryRun(undefined);
            });
          } catch (error) {
            if (!(error instanceof DryRun)) throw error;
          }
        } else {
          const out = await db.transaction(() => fn(item, index));
          created = out?.created;
        }
        results.push({
          id,
          status: 'ok',
          error: null,
          ...(created ? { created_id: created } : {}),
        });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (options.policy === 'reject_everything' && !options.dryRun) {
          throw new ApiError(
            error.items.map((entry) => ({
              code: entry.code,
              message: entry.message,
              messageKey: entry.message_key,
              field: `items[${String(index)}]${entry.field ? `.${entry.field}` : ''}`,
              ...(entry.details ? { details: entry.details } : {}),
            })),
            { status: error.status },
          );
        }
        results.push({
          id,
          status: options.policy === 'ignore_failed' ? 'skipped' : 'failed',
          error: first(error),
        });
      }
    }
    return {
      results,
      ok: results.filter((row) => row.status === 'ok').length,
      failed: results.filter((row) => row.status !== 'ok').length,
      bulk_operation: null,
    };
  }

  const productCreate: OperationHandler<typeof productBulkCreate> = (input, context) =>
    run(
      input.products,
      { policy: input.error_policy },
      (_item, index) => `products[${String(index)}]`,
      async (item) => {
        const made = await p.create(item, context);
        return { created: made.id };
      },
    ).then((result) => ({
      ...result,
      results: result.results.map((row) => ({ ...row, id: row.created_id ?? row.id })),
    }));

  const productDelete: OperationHandler<typeof productBulkDelete> = (input, context) =>
    run(
      input.ids,
      { policy: 'reject_failed_rows' },
      (id) => id,
      async (id) => {
        await p.delete({ id }, context);
      },
    );

  const productPublish: OperationHandler<typeof productBulkPublish> = (input, context) =>
    run(
      input.ids,
      { policy: 'reject_failed_rows' },
      (id) => id,
      async (id) => {
        if (input.activate) await p.activate({ id }, context);
        await p.updateChannelListings(
          {
            id,
            add_or_update: input.channels.map((channel) => ({
              channel,
              is_published: true,
              published_at: input.published_at ?? deps.now().toISOString(),
              ...(input.available_for_purchase_at === undefined
                ? {}
                : { available_for_purchase_at: input.available_for_purchase_at }),
            })),
          },
          context,
        );
      },
    );

  const productUnpublish: OperationHandler<typeof productBulkUnpublish> = (input, context) =>
    run(
      input.ids,
      { policy: 'reject_failed_rows' },
      (id) => id,
      async (id) => {
        const environment = environmentOf(context);
        const product = await findProduct(environment.id, id, { field: 'ids' });
        const channelIds = input.channels.map((ref) => decodePublicId('chn', ref));
        const present = await db
          .select({ channel: schema.productChannelListing.channel_id })
          .from(schema.productChannelListing)
          .where(eq(schema.productChannelListing.product_id, product.id));
        const have = new Set(present.map((row) => row.channel));
        const todo = input.channels.filter((_ref, index) => {
          const channel = channelIds[index];
          return channel !== undefined && have.has(channel);
        });
        if (todo.length === 0) return;
        await p.updateChannelListings(
          { id, add_or_update: todo.map((channel) => ({ channel, is_published: false })) },
          context,
        );
      },
    );

  /** BR-F07-50 for one product in the trash: needs the store administrator (`settings:write`). */
  const purge: OperationHandler<typeof productPurge> = async (input, context) => {
    if (!context.principal.permissions.has('settings:write')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        details: { required: ['settings:write'], reason: 'store_admin_only' },
      });
    }
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, input.id, {
      lock: true,
      deleted: 'only',
      field: 'id',
    });
    const variants = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(eq(schema.productVariant.product_id, product.id));
    await deps.assignments.clear(
      [
        { kind: 'product', id: product.id },
        ...variants.map((variant) => ({ kind: 'variant' as const, id: variant.id })),
      ],
      context,
    );
    await deps.assetUsages.sync({ type: 'product', id: product.id }, 'media', []);
    await deps.stock.purge(
      variants.map((variant) => variant.id),
      context,
    );
    // Listings, media, translations and variants go with the row (ON DELETE CASCADE); the price
    // history is kept until its retention ends (BR-F07-50).
    await db.delete(schema.product).where(eq(schema.product.id, product.id));
    await writeAudit(deps.audit, context, {
      operation: 'product.purge',
      action: 'delete',
      resource: { type: 'product', id: product.id, display: product.name },
      before: product,
    });
    await emit(context, 'product.purged', product.id, {
      product_id: encodePublicId('prd', product.id),
      slug: product.slug,
      variant_ids: variants.map((variant) => encodePublicId('var', variant.id)),
    });
    return { id: encodePublicId('prd', product.id) };
  };

  // -------------------------------------------------------------------------------------------
  // variants

  const variantCreate: OperationHandler<typeof variantBulkCreate> = (input, context) =>
    run(
      input.variants,
      { policy: input.error_policy },
      (_item, index) => `variants[${String(index)}]`,
      async (item) => {
        const made = await v.create({ ...item, product: input.product }, context);
        return { created: made.id };
      },
    );

  const variantUpdate: OperationHandler<typeof variantBulkUpdate> = (input, context) =>
    run(
      input.items,
      { policy: input.error_policy },
      (item) => item.id,
      async (item) => {
        await v.update(item, context);
      },
    );

  const variantDelete: OperationHandler<typeof variantBulkDelete> = (input, context) =>
    run(
      input.ids,
      { policy: 'reject_failed_rows' },
      (id) => id,
      async (id) => {
        await v.delete({ id }, context);
      },
    );

  const listingBulkUpdate: OperationHandler<typeof variantChannelListingBulkUpdate> = (
    input,
    context,
  ) =>
    run(
      input.items,
      { policy: input.error_policy },
      (item) => `${item.variant}@${item.channel}`,
      async (item) => {
        const environment = environmentOf(context);
        const variant = await findVariant(environment.id, item.variant, {
          lock: true,
          field: 'variant',
        });
        const product = await findProduct(
          environment.id,
          encodePublicId('prd', variant.product_id),
          { lock: true },
        );
        await listings.updateVariantListings(
          context,
          product,
          variant,
          {
            add_or_update: [
              {
                channel: item.channel,
                ...(item.price === undefined ? {} : { price: item.price }),
                ...(item.compare_at === undefined ? {} : { compare_at: item.compare_at }),
                ...(item.cost === undefined ? {} : { cost: item.cost }),
                ...(item.is_available_for_purchase === undefined
                  ? {}
                  : { is_available_for_purchase: item.is_available_for_purchase }),
              },
            ],
          },
          {
            field: 'items',
            operation: 'variant_channel_listing.bulk_update',
            source: input.source,
          },
        );
      },
    );

  // -------------------------------------------------------------------------------------------
  // product.bulk_update (§8.19)

  async function adjustPrices(
    context: OperationContext,
    productId: string,
    operation: Extract<BulkUpdateOperation, { op: 'adjust_price' }>,
    index: number,
  ) {
    const environment = environmentOf(context);
    const field = `operations[${String(index)}]`;
    const channelId = decodePublicId('chn', operation.channel);
    if (!channelId) throw new ApiError({ code: 'NOT_FOUND', field: `${field}.channel` });
    const [channel] = await db
      .select({ id: schema.channel.id, currency: schema.channel.currency_code })
      .from(schema.channel)
      .where(
        and(eq(schema.channel.environment_id, environment.id), eq(schema.channel.id, channelId)),
      )
      .limit(1);
    if (!channel) throw new ApiError({ code: 'NOT_FOUND', field: `${field}.channel` });
    const [currency] = await db
      .select({ decimals: schema.currency.decimals })
      .from(schema.currency)
      .where(eq(schema.currency.code, channel.currency))
      .limit(1);
    const decimals = currency?.decimals ?? 2;
    const product = await findProduct(environment.id, encodePublicId('prd', productId), {
      lock: true,
    });
    const rows = await db
      .select({ vcl: schema.variantChannelListing, variant: schema.productVariant })
      .from(schema.variantChannelListing)
      .innerJoin(
        schema.productVariant,
        eq(schema.productVariant.id, schema.variantChannelListing.variant_id),
      )
      .where(
        and(
          eq(schema.productVariant.product_id, productId),
          eq(schema.variantChannelListing.channel_id, channel.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .orderBy(schema.productVariant.sort_order);
    const amount = Number(operation.value);
    for (const { vcl, variant } of rows) {
      const toCompare = operation.apply_to === 'price_to_compare_at';
      const target = operation.apply_to === 'compare_at' ? vcl.compare_at_amount : vcl.price_amount;
      if (target === null && operation.mode !== 'set') continue;
      if (toCompare && vcl.price_amount === null) continue;
      const next = roundPrice(
        adjustedAmount(target === null ? 0 : Number(target), operation.mode, amount),
        operation.rounding,
        decimals,
      ).toFixed(decimals);
      const item =
        operation.apply_to === 'compare_at'
          ? { channel: operation.channel, compare_at: next }
          : {
              channel: operation.channel,
              price: next,
              ...(toCompare ? { compare_at: Number(vcl.price_amount).toFixed(decimals) } : {}),
            };
      await listings.updateVariantListings(
        context,
        product,
        variant,
        { add_or_update: [item] },
        { field, operation: 'product.bulk_update', source: 'bulk' },
      );
    }
  }

  async function updateOne(
    context: OperationContext,
    ref: string,
    operations: readonly BulkUpdateOperation[],
  ) {
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, ref, { field: 'ids' });
    const update: Parameters<OperationHandler<typeof productUpdateOperation>>[0] = { id: ref };
    const target = update as Record<string, unknown>;
    const entries: Record<string, unknown>[] = [];
    const listingOps: Extract<BulkUpdateOperation, { op: 'channel_listing' }>[] = [];
    const priceOps: [Extract<BulkUpdateOperation, { op: 'adjust_price' }>, number][] = [];
    const membershipOps: [Extract<BulkUpdateOperation, { op: 'add' | 'remove' }>, string][] = [];
    for (const [index, operation] of operations.entries()) {
      const field = `operations[${String(index)}]`;
      if (operation.op === 'set') {
        if (operation.field === 'status') {
          if (operation.value === null) throw invalid(`${field}.value`, 'status_required');
          target['status'] = operation.value;
        } else {
          const key = {
            brand_id: 'brand',
            primary_category_id: 'primary_category',
            tax_class_id: 'tax_class',
          }[operation.field];
          target[key] = operation.value;
        }
      } else if (operation.op === 'add' || operation.op === 'remove') {
        // Tags, additional categories and manual collections are stored by F08.
        const required = MEMBERSHIP_PERMISSIONS[operation.field];
        if (!context.principal.permissions.has(required)) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            field,
            details: { required: [required] },
          });
        }
        membershipOps.push([operation, field]);
      } else if (operation.op === 'set_attribute') {
        entries.push({ attribute: operation.attribute, ...operation.value });
      } else if (operation.op === 'channel_listing') listingOps.push(operation);
      else
        priceOps.push([operation as Extract<BulkUpdateOperation, { op: 'adjust_price' }>, index]);
    }
    if (entries.length > 0) target['attributes'] = entries;
    if (Object.keys(target).length > 1) {
      await p.update(update, context);
    }
    if (listingOps.length > 0) {
      const now = deps.now().toISOString();
      const resolveNow = (value: string | null | undefined) => (value === 'now' ? now : value);
      await p.updateChannelListings(
        {
          id: ref,
          add_or_update: listingOps.map((operation) => ({
            channel: operation.channel,
            ...(operation.value.is_published === undefined
              ? {}
              : { is_published: operation.value.is_published }),
            ...(operation.value.published_at === undefined
              ? operation.value.is_published
                ? { published_at: now }
                : {}
              : { published_at: resolveNow(operation.value.published_at) }),
            ...(operation.value.unpublish_at === undefined
              ? {}
              : { unpublish_at: operation.value.unpublish_at }),
            ...(operation.value.visible_in_listings === undefined
              ? {}
              : { visible_in_listings: operation.value.visible_in_listings }),
            ...(operation.value.available_for_purchase_at === undefined
              ? {}
              : {
                  available_for_purchase_at: resolveNow(operation.value.available_for_purchase_at),
                }),
          })),
        },
        context,
      );
    }
    for (const [operation, index] of priceOps) {
      await adjustPrices(context, product.id, operation, index);
    }
    for (const [operation, field] of membershipOps) {
      try {
        await deps.memberships.change(
          operation.op,
          operation.field,
          product.id,
          operation.value,
          context,
        );
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        throw new ApiError(
          error.items.map((entry) => ({
            code: entry.code,
            message: entry.message,
            messageKey: entry.message_key,
            // The owner's field names its own input; the item points at the operation's value.
            field: `${field}.value`,
            ...(entry.details ? { details: entry.details } : {}),
          })),
          { status: error.status },
        );
      }
    }
  }

  const productUpdate: OperationHandler<typeof productBulkUpdate> = async (input, context) => {
    const environment = environmentOf(context);
    if (input.filter !== undefined || input.catalog_filter !== undefined) {
      const id = await deps.bulk.enqueue({
        kind: 'product_bulk_update',
        payload: { ...input },
        environmentId: environment.id,
        actor: context.principal.actor,
        requestId: context.requestId,
      });
      return { results: [], ok: 0, failed: 0, bulk_operation: id };
    }
    if (input.ids === undefined || input.ids.length === 0) {
      throw invalid('ids', 'ids_or_filter_required');
    }
    return run(
      input.ids,
      { policy: input.error_policy, dryRun: input.dry_run },
      (id) => id,
      async (id) => {
        await updateOne(context, id, input.operations);
      },
    );
  };

  return {
    productCreate,
    productDelete,
    productPublish,
    productUnpublish,
    purge,
    productUpdate,
    variantCreate,
    variantUpdate,
    variantDelete,
    listingBulkUpdate,
  };
}
