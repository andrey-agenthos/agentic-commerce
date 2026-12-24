import {
  ApiError,
  assertExpectedVersion,
  encodePublicId,
  MAX_VARIANTS_PER_PRODUCT,
  productError,
  type variantCreate,
  type variantDelete,
  type variantGet,
  type variantSetMedia,
  type variantUpdate,
  type variantUpdateChannelListings,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import { attributeIntegration } from './attribute-integration.js';
import type { MediaService } from './media.js';
import { viewerOf, type ListingService } from './listings.js';
import type { Viewer } from './listing-present.js';
import type { ProductDependencies } from './ports.js';
import { loadAssigned, loadListings, presentVariant, productId } from './present.js';
import {
  actorColumns,
  createdColumns,
  deletedColumns,
  VARIANT_CHANGE_FIELDS,
  type ProductService,
} from './service.js';
import {
  diffFields,
  emit,
  environmentOf,
  findProduct,
  findVariant,
  Issues,
  omit,
  typeOf,
  writeAudit,
} from './support.js';
import { checkVariantUniqueness, duplicateGtinWarning, variantColumns } from './variant-fields.js';

type VariantRow = schema.ProductVariantRow;

export function variantHandlers(
  deps: ProductDependencies,
  service: ProductService,
  listings: ListingService,
  media: MediaService,
) {
  const integration = attributeIntegration(deps);
  async function context(variant: VariantRow) {
    const [product] = await db
      .select()
      .from(schema.product)
      .where(eq(schema.product.id, variant.product_id))
      .limit(1);
    const row = product as schema.ProductRow;
    return { product: row, type: await typeOf(row.product_type_id) };
  }

  const present = async (variant: VariantRow, viewer: Viewer) => {
    const { product, type } = await context(variant);
    const data = await loadListings(product.id, [variant.id], deps.now(), viewer);
    const attributes = await loadAssigned(deps.assignments, type.id, { variants: [variant.id] });
    return presentVariant(variant, { product, type }, attributes, data);
  };

  const get: OperationHandler<typeof variantGet> = async (input, ctx) => {
    const environment = environmentOf(ctx);
    return present(await findVariant(environment.id, input.id, { field: 'id' }), viewerOf(ctx));
  };

  const create: OperationHandler<typeof variantCreate> = async (input, ctx) => {
    const environment = environmentOf(ctx);
    const product = await findProduct(environment.id, input.product, {
      lock: true,
      field: 'product',
    });
    const type = await typeOf(product.product_type_id);
    const settings = await deps.settings.read(environment.id);
    const issues = new Issues();

    // BR-F07-03: a type without variants has exactly one, created with the product.
    if (!type.has_variants) issues.add(productError('PRODUCT_TYPE_HAS_NO_VARIANTS', 'product'));
    const current = await service.countVariants(product.id);
    if (current >= MAX_VARIANTS_PER_PRODUCT) {
      issues.add(
        new ApiError({
          code: 'PLAN_LIMIT_EXCEEDED',
          field: 'product',
          details: { limit: MAX_VARIANTS_PER_PRODUCT },
        }),
      );
    }
    const fields = omit(input, 'product');
    const columns = variantColumns(fields, {
      prefix: '',
      type,
      settings,
      now: deps.now(),
      issues,
    });
    await checkVariantUniqueness(environment.id, columns, { prefix: '', issues });
    issues.throwIfAny();

    const [last] = await db
      .select({ n: sql<string>`coalesce(max(${schema.productVariant.sort_order}), -1)::text` })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${product.id} and ${schema.productVariant.deleted_at} is null`,
      );
    const [row] = await db
      .insert(schema.productVariant)
      .values({
        ...columns,
        environment_id: environment.id,
        product_id: product.id,
        sort_order: Number(last?.n ?? -1) + 1,
        ...createdColumns(ctx),
      })
      .returning();
    const variant = row as VariantRow;
    await integration.setValues(ctx, { kind: 'variant', id: variant.id }, input.attributes, {
      create: true,
    });
    const selectionIssues = new Issues();
    await integration.settleSelection(
      type,
      product.id,
      [{ row: variant, prefix: '' }],
      selectionIssues,
    );
    selectionIssues.throwIfAny();
    await integration.refreshMissing(product.id);
    const updated = await service.variantsChanged(ctx, product);
    await writeAudit(deps.audit, ctx, {
      operation: 'variant.create',
      action: 'create',
      resource: {
        type: 'product_variant',
        id: variant.id,
        display: variant.sku ?? product.name,
        parent: { type: 'product', id: product.id },
      },
      after: variant,
    });
    await emit(ctx, 'variant.created', variant.id, await service.variantSnapshot(variant, updated));
    const warnings: { code: string; field?: string; details?: Record<string, unknown> }[] =
      await duplicateGtinWarning(environment.id, variant.gtin, variant.id, 'gtin');
    if (input.channel_listings !== undefined && input.channel_listings.length > 0) {
      warnings.push(
        ...(await listings.updateVariantListings(
          ctx,
          updated,
          variant,
          { add_or_update: input.channel_listings },
          { field: 'channel_listings', operation: 'variant.create' },
        )),
      );
    }
    return { ...(await present(variant, viewerOf(ctx))), warnings };
  };

  const update: OperationHandler<typeof variantUpdate> = async (input, ctx) => {
    const environment = environmentOf(ctx);
    const current = await findVariant(environment.id, input.id, { lock: true, field: 'id' });
    assertExpectedVersion(current.version, input.expected_version);
    const { product, type } = await context(current);
    const settings = await deps.settings.read(environment.id);
    const issues = new Issues();
    const fields = omit(input, 'id', 'expected_version');
    const columns = variantColumns(fields, {
      prefix: '',
      type,
      settings,
      current,
      now: deps.now(),
      issues,
    });
    await checkVariantUniqueness(environment.id, columns, {
      prefix: '',
      excludeId: current.id,
      issues,
    });
    issues.throwIfAny();

    const [row] = await db
      .update(schema.productVariant)
      .set({ ...columns, version: sql`${schema.productVariant.version} + 1`, ...actorColumns(ctx) })
      .where(eq(schema.productVariant.id, current.id))
      .returning();
    const after = row as VariantRow;
    const attributeChanges = await integration.setValues(
      ctx,
      { kind: 'variant', id: after.id },
      input.attributes,
    );
    if (input.attributes !== undefined) {
      const selectionIssues = new Issues();
      await integration.settleSelection(
        type,
        product.id,
        [{ row: after, prefix: '' }],
        selectionIssues,
      );
      selectionIssues.throwIfAny();
      await integration.refreshMissing(product.id);
    }
    await writeAudit(deps.audit, ctx, {
      operation: 'variant.update',
      action: 'update',
      resource: {
        type: 'product_variant',
        id: after.id,
        display: after.sku ?? product.name,
        parent: { type: 'product', id: product.id },
      },
      before: current,
      after,
    });
    const changes: Record<string, [unknown, unknown]> = {
      ...diffFields(current, after, VARIANT_CHANGE_FIELDS),
      ...(Object.keys(attributeChanges).length > 0
        ? { attributes: [null, attributeChanges] as [unknown, unknown] }
        : {}),
    };
    if (Object.keys(changes).length > 0) {
      await emit(
        ctx,
        'variant.updated',
        after.id,
        await service.variantSnapshot(after, product),
        changes,
      );
    }
    const warnings: { code: string; field?: string; details?: Record<string, unknown> }[] =
      columns.gtin ? await duplicateGtinWarning(environment.id, after.gtin, after.id, 'gtin') : [];
    if (input.channel_listings !== undefined && input.channel_listings.length > 0) {
      warnings.push(
        ...(await listings.updateVariantListings(
          ctx,
          product,
          after,
          { add_or_update: input.channel_listings },
          { field: 'channel_listings', operation: 'variant.update' },
        )),
      );
    }
    return { ...(await present(after, viewerOf(ctx))), warnings };
  };

  const updateChannelListings: OperationHandler<typeof variantUpdateChannelListings> = async (
    input,
    ctx,
  ) => {
    const environment = environmentOf(ctx);
    const variant = await findVariant(environment.id, input.id, { lock: true, field: 'id' });
    const { product } = await context(variant);
    const warnings = await listings.updateVariantListings(ctx, product, variant, input, {
      field: 'add_or_update',
      operation: 'variant.update_channel_listings',
    });
    const fresh = await findVariant(environment.id, input.id);
    return { ...(await present(fresh, viewerOf(ctx))), warnings };
  };

  const remove: OperationHandler<typeof variantDelete> = async (input, ctx) => {
    const environment = environmentOf(ctx);
    const current = await findVariant(environment.id, input.id, { lock: true, field: 'id' });
    const product = await findProduct(environment.id, productIdOf(current), { lock: true });
    // BR-F07-02: the last variant stays; delete the product instead.
    if ((await service.countVariants(product.id)) <= 1) {
      throw productError('LAST_VARIANT', 'id');
    }
    const [row] = await db
      .update(schema.productVariant)
      .set({
        ...deletedColumns(ctx, deps.now()),
        version: sql`${schema.productVariant.version} + 1`,
        ...actorColumns(ctx),
      })
      .where(and(eq(schema.productVariant.id, current.id)))
      .returning();
    const deleted = row as VariantRow;
    await integration.refreshMissing(product.id);
    await listings.recomputePriceCache(product.id);
    const updated = await service.variantsChanged(ctx, product);
    await writeAudit(deps.audit, ctx, {
      operation: 'variant.delete',
      action: 'delete',
      resource: {
        type: 'product_variant',
        id: deleted.id,
        display: deleted.sku ?? product.name,
        parent: { type: 'product', id: product.id },
      },
      before: current,
      after: deleted,
    });
    await emit(ctx, 'variant.deleted', deleted.id, await service.variantSnapshot(deleted, updated));
    return { id: encodePublicId('var', deleted.id) };
  };

  const setMedia: OperationHandler<typeof variantSetMedia> = async (input, ctx) => {
    const environment = environmentOf(ctx);
    const variant = await findVariant(environment.id, input.id, { lock: true, field: 'id' });
    const { product } = await context(variant);
    const outcome = await media.setVariantMedia(ctx, product, variant, input.product_media_ids);
    const fresh = await findVariant(environment.id, input.id);
    if (outcome.before.join() !== outcome.after.join()) {
      await emit(ctx, 'variant.updated', fresh.id, await service.variantSnapshot(fresh, product), {
        media: [outcome.before, outcome.after],
      });
    }
    return { ...(await present(fresh, viewerOf(ctx))), warnings: [] };
  };

  return { get, create, update, updateChannelListings, setMedia, delete: remove };
}

export type VariantHandlers = ReturnType<typeof variantHandlers>;

const productIdOf = (variant: VariantRow): string => productId(variant.product_id);
