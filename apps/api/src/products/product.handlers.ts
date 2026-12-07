import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  PRODUCT_RESTORE_DAYS,
  productError,
  MAX_VARIANTS_PER_PRODUCT,
  type productActivate,
  type productAddMedia,
  type productArchive,
  type productCreate,
  type productDelete,
  type productGet,
  type productRemoveMedia,
  type productReorderMedia,
  type productReorderVariants,
  type productRestore,
  type productSetDefaultVariant,
  type productUnarchive,
  type productUpdate,
  type productUpdateChannelListings,
  type productUpdateMedia,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import { attributeIntegration } from './attribute-integration.js';
import { listingService, viewerOf } from './listings.js';
import { mediaService } from './media.js';
import type { ProductDependencies } from './ports.js';
import {
  diffFields,
  emit,
  environmentOf,
  findProduct,
  findType,
  findVariant,
  invalid,
  Issues,
  typeOf,
  writeAudit,
} from './support.js';
import {
  actorColumns,
  createdColumns,
  deletedColumns,
  productFieldColumns,
  productService,
} from './service.js';
import { normalizeText, slugOf } from './rules.js';
import {
  checkVariantUniqueness,
  duplicateGtinWarning,
  variantColumns,
  type VariantColumns,
  type VariantInput,
} from './variant-fields.js';

type ProductRow = schema.ProductRow;
type Warnings = { code: string; field?: string; details?: Record<string, unknown> }[];

const DAY_MS = 86_400_000;

/** §7.1: the status changes a product may make on its own (deletion has its own operations). */
const TRANSITIONS: Record<schema.ProductStatus, readonly schema.ProductStatus[]> = {
  draft: ['active', 'archived'],
  active: ['draft', 'archived'],
  archived: ['draft'],
};

function requirePublish(context: Parameters<typeof environmentOf>[0]): void {
  if (!context.principal.permissions.has('products:publish')) {
    throw new ApiError({ code: 'PERMISSION_DENIED', details: { required: ['products:publish'] } });
  }
}

function assertTransition(from: schema.ProductStatus, to: schema.ProductStatus): void {
  if (!TRANSITIONS[from].includes(to)) {
    throw new ApiError({ code: 'STATE_TRANSITION', details: { from, to } });
  }
}

const statusColumns = (to: schema.ProductStatus, now: Date) => ({
  status: to,
  status_changed_at: now,
  archived_at: to === 'archived' ? now : null,
});

export function productHandlers(deps: ProductDependencies) {
  const service = productService(deps);
  const integration = attributeIntegration(deps);
  const listings = listingService(deps, service, integration);
  const media = mediaService(deps);

  /** Inserts the variants of a new product in order; returns the rows. */
  async function insertVariants(
    context: Parameters<OperationHandler<typeof productCreate>>[1],
    product: ProductRow,
    columns: VariantColumns[],
    startSort: number,
  ) {
    if (columns.length === 0) return [];
    return db
      .insert(schema.productVariant)
      .values(
        columns.map((column, index) => ({
          ...column,
          environment_id: product.environment_id,
          product_id: product.id,
          sort_order: startSort + index,
          ...createdColumns(context),
        })),
      )
      .returning();
  }

  const create: OperationHandler<typeof productCreate> = async (input, context) => {
    const environment = environmentOf(context);
    if (input.status === 'active') requirePublish(context);
    const settings = await deps.settings.read(environment.id);
    const type = await findType(environment.id, input.product_type);
    const issues = new Issues();
    const now = deps.now();

    const name = normalizeText(input.name);
    if (name === '') issues.add(new ApiError({ code: 'REQUIRED', field: 'name' }));

    // BR-F07-02, 02a, 03: how many variants the type allows and needs.
    const given = input.variants ?? [];
    if (!type.has_variants && given.length > 1) {
      issues.add(productError('PRODUCT_TYPE_HAS_NO_VARIANTS', 'variants'));
    }
    if (type.has_variants && type.variant_selection_count > 0 && given.length === 0) {
      issues.add(productError('VARIANTS_REQUIRED', 'variants'));
    }
    const variantInputs: VariantInput[] = given.length > 0 ? [...given] : [{}];

    let slug = '';
    if (input.slug !== undefined) {
      try {
        await service.checkSlug(environment.id, input.slug);
        slug = input.slug;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
      }
    } else if (name !== '') {
      slug = await service.generateSlug(environment.id, slugOf(name));
    }

    const fields = await productFieldColumns(environment.id, input, type, issues);
    if (
      typeof fields.external_reference === 'string' &&
      (await service.externalReferenceTaken(environment.id, fields.external_reference))
    ) {
      issues.add(new ApiError({ code: 'UNIQUE', field: 'external_reference' }));
    }

    const warnings: Warnings = [];
    const batchSkus = new Map<string, number>();
    const batchReferences = new Map<string, number>();
    const columns: VariantColumns[] = [];
    for (const [index, variant] of variantInputs.entries()) {
      const prefix = given.length > 0 ? `variants[${String(index)}]` : 'variants[0]';
      const column = variantColumns(variant, { prefix, type, settings, now, issues });
      await checkVariantUniqueness(environment.id, column, {
        prefix,
        batchSkus,
        batchReferences,
        index,
        issues,
      });
      if (typeof column.sku === 'string') {
        const key = column.sku.toLowerCase();
        if (!batchSkus.has(key)) batchSkus.set(key, index);
      }
      if (
        typeof column.external_reference === 'string' &&
        !batchReferences.has(column.external_reference)
      ) {
        batchReferences.set(column.external_reference, index);
      }
      warnings.push(
        ...(await duplicateGtinWarning(environment.id, column.gtin, undefined, `${prefix}.gtin`)),
      );
      columns.push(column);
    }

    // `default_variant`: a position or `sku:<sku>` among the variants of this call.
    let defaultIndex = 0;
    if (input.default_variant !== undefined) {
      const wanted = input.default_variant;
      const position =
        typeof wanted === 'number'
          ? wanted
          : columns.findIndex(
              (column) => column.sku?.toLowerCase() === wanted.replace(/^sku:/, '').toLowerCase(),
            );
      if (position < 0 || position >= columns.length) {
        issues.add(invalid('default_variant', 'not_among_the_variants'));
      } else defaultIndex = position;
    }
    issues.throwIfAny();

    const [row] = await db
      .insert(schema.product)
      .values({
        ...fields,
        environment_id: environment.id,
        product_type_id: type.id,
        name,
        slug,
        ...createdColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    const variants = await insertVariants(context, row, columns, 0);
    const defaultVariant = variants[defaultIndex] as schema.ProductVariantRow;

    // F06 assignments, then the selection signature of each variant (BR-F07-04).
    await integration.setValues(context, { kind: 'product', id: row.id }, input.attributes, {
      create: true,
    });
    for (const [index, variant] of variants.entries()) {
      await integration.setValues(
        context,
        { kind: 'variant', id: variant.id },
        variantInputs[index]?.attributes,
        { create: true },
      );
    }
    const selectionIssues = new Issues();
    await integration.settleSelection(
      type,
      row.id,
      variants.map((variant, index) => ({ row: variant, prefix: `variants[${String(index)}]` })),
      selectionIssues,
    );
    selectionIssues.throwIfAny();
    if (input.status === 'active') await integration.publishGate(row, settings);
    await integration.refreshMissing(row.id);

    const [saved] = await db
      .update(schema.product)
      .set({
        default_variant_id: defaultVariant.id,
        available_variant_count: variants.length,
        ...(input.status === 'active' ? statusColumns('active', now) : {}),
      })
      .where(eq(schema.product.id, row.id))
      .returning();
    const product = saved as ProductRow;

    await writeAudit(deps.audit, context, {
      operation: 'product.create',
      action: 'create',
      resource: { type: 'product', id: product.id, display: product.name },
      after: product,
    });
    await emit(context, 'product.created', product.id, await service.snapshot(product));
    for (const variant of variants) {
      await writeAudit(deps.audit, context, {
        operation: 'product.create',
        action: 'create',
        resource: {
          type: 'product_variant',
          id: variant.id,
          display: variant.sku ?? product.name,
          parent: { type: 'product', id: product.id },
        },
        after: variant,
      });
      await emit(
        context,
        'variant.created',
        variant.id,
        await service.variantSnapshot(variant, product),
      );
    }

    // Channel listings last: the product and its variants exist, `product.created` is out.
    if (input.channel_listings !== undefined && input.channel_listings.length > 0) {
      await listings.updateProductListings(
        context,
        product,
        { add_or_update: input.channel_listings },
        { field: 'channel_listings', operation: 'product.create' },
      );
    }
    for (const [index, variant] of variants.entries()) {
      const items = variantInputs[index]?.channel_listings;
      if (items === undefined || items.length === 0) continue;
      warnings.push(
        ...(await listings.updateVariantListings(
          context,
          product,
          variant,
          { add_or_update: items },
          { field: `variants[${String(index)}].channel_listings`, operation: 'product.create' },
        )),
      );
    }
    if (input.status === 'active') {
      await listings.refreshVisibility(context, product.id, { cause: 'status' });
    }
    return service.result(
      await findProduct(environment.id, encodePublicId('prd', product.id)),
      warnings,
      viewerOf(context),
    );
  };

  const get: OperationHandler<typeof productGet> = async (input, context) => {
    const environment = environmentOf(context);
    return service.present(
      await findProduct(environment.id, input.id, { field: 'id' }),
      viewerOf(context),
    );
  };

  const update: OperationHandler<typeof productUpdate> = async (input, context) => {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    assertExpectedVersion(current.version, input.expected_version);
    const type = await typeOf(current.product_type_id);
    const issues = new Issues();
    const changes = await productFieldColumns(environment.id, input, type, issues);
    const target = input.status;
    if (target !== undefined && target !== current.status) {
      requirePublish(context);
      assertTransition(current.status, target);
    }

    if (input.name !== undefined) {
      const name = normalizeText(input.name);
      if (name === '') issues.add(new ApiError({ code: 'REQUIRED', field: 'name' }));
      else changes.name = name;
    }
    if (input.slug !== undefined && input.slug !== current.slug) {
      try {
        await service.checkSlug(environment.id, input.slug, current.id);
        changes.slug = input.slug;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
      }
    } else if (input.regenerate_slug === true) {
      const base = slugOf(changes.name ?? current.name);
      changes.slug = await service.generateSlug(environment.id, base, current.id);
    }
    if (
      typeof changes.external_reference === 'string' &&
      changes.external_reference !== current.external_reference &&
      (await service.externalReferenceTaken(environment.id, changes.external_reference, current.id))
    ) {
      issues.add(new ApiError({ code: 'UNIQUE', field: 'external_reference' }));
    }
    issues.throwIfAny();

    const attributeChanges = await integration.setValues(
      context,
      { kind: 'product', id: current.id },
      input.attributes,
    );
    if (target !== undefined && target !== current.status) {
      if (target === 'active') {
        // The gate sees what this call changes (name, slug, category) and the values just set.
        await integration.publishGate(
          { ...current, ...changes } as ProductRow,
          await deps.settings.read(environment.id),
        );
      }
      Object.assign(changes, statusColumns(target, deps.now()));
    }
    if (input.attributes !== undefined) await integration.refreshMissing(current.id);

    const patched = await service.patchProduct(context, current, changes, {
      audit: 'product.update',
      extraChanges:
        Object.keys(attributeChanges).length > 0 ? { attributes: [null, attributeChanges] } : {},
    });
    if (input.channel_listings !== undefined) {
      await listings.updateProductListings(
        context,
        patched,
        { add_or_update: input.channel_listings },
        { field: 'channel_listings', operation: 'product.update' },
      );
    }
    if (target !== undefined && target !== current.status) {
      await listings.refreshVisibility(context, patched.id, { cause: 'status' });
    }
    return service.result(await findProduct(environment.id, input.id), [], viewerOf(context));
  };

  const updateChannelListings: OperationHandler<typeof productUpdateChannelListings> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    const outcome = await listings.updateProductListings(context, current, input, {
      field: 'add_or_update',
      operation: 'product.update_channel_listings',
    });
    return service.result(
      await findProduct(environment.id, input.id),
      outcome.warnings,
      viewerOf(context),
    );
  };

  /** Runs a media change on the locked product and returns the product as the API shows it. */
  async function changeMedia(
    input: { id: string },
    context: Parameters<typeof environmentOf>[0],
    change: (product: ProductRow) => Promise<ProductRow>,
  ) {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    await change(current);
    return service.result(await findProduct(environment.id, input.id), [], viewerOf(context));
  }

  const addMedia: OperationHandler<typeof productAddMedia> = (input, context) =>
    changeMedia(input, context, (product) => media.add(context, product, input.items));
  const updateMedia: OperationHandler<typeof productUpdateMedia> = (input, context) =>
    changeMedia(input, context, (product) => media.update(context, product, input));
  const removeMedia: OperationHandler<typeof productRemoveMedia> = (input, context) =>
    changeMedia(input, context, (product) => media.remove(context, product, input.media_ids));
  const reorderMedia: OperationHandler<typeof productReorderMedia> = (input, context) =>
    changeMedia(input, context, (product) => media.reorder(context, product, input.media_ids));

  /** Moves the product to `to` (§7.1); the same status again is a no-op. */
  async function move(
    input: { id: string },
    context: Parameters<typeof environmentOf>[0],
    to: schema.ProductStatus,
    audit: string,
    event?: string,
  ) {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    if (current.status === to) return service.result(current, [], viewerOf(context));
    assertTransition(current.status, to);
    if (to === 'active') {
      await integration.publishGate(current, await deps.settings.read(environment.id));
    }
    const after = await service.patchProduct(context, current, statusColumns(to, deps.now()), {
      audit,
      ...(event ? { event } : {}),
    });
    await listings.refreshVisibility(context, after.id, { cause: 'status' });
    return service.result(await findProduct(environment.id, input.id), [], viewerOf(context));
  }

  const activate: OperationHandler<typeof productActivate> = (input, context) =>
    move(input, context, 'active', 'product.activate');
  const archive: OperationHandler<typeof productArchive> = (input, context) =>
    move(input, context, 'archived', 'product.archive', 'product.archived');
  const unarchive: OperationHandler<typeof productUnarchive> = (input, context) =>
    move(input, context, 'draft', 'product.unarchive');

  const remove: OperationHandler<typeof productDelete> = async (input, context) => {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    const now = deps.now();
    const variants = await db
      .update(schema.productVariant)
      .set({
        ...deletedColumns(context, now),
        version: sql`${schema.productVariant.version} + 1`,
        ...actorColumns(context),
      })
      .where(
        and(
          eq(schema.productVariant.product_id, current.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .returning();
    const [row] = await db
      .update(schema.product)
      .set({
        ...deletedColumns(context, now),
        version: sql`${schema.product.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.product.id, current.id))
      .returning();
    const deleted = row as ProductRow;
    await listings.refreshVisibility(context, deleted.id, { cause: 'delete' });
    await writeAudit(deps.audit, context, {
      operation: 'product.delete',
      action: 'delete',
      resource: { type: 'product', id: deleted.id, display: deleted.name },
      before: current,
      after: deleted,
    });
    for (const variant of variants) {
      await emit(
        context,
        'variant.deleted',
        variant.id,
        await service.variantSnapshot(variant, deleted),
      );
    }
    await emit(context, 'product.deleted', deleted.id, await service.snapshot(deleted));
    return {
      id: encodePublicId('prd', deleted.id),
      deleted_at: now.toISOString(),
      purge_after: new Date(now.getTime() + PRODUCT_RESTORE_DAYS * DAY_MS).toISOString(),
    };
  };

  const restore: OperationHandler<typeof productRestore> = async (input, context) => {
    const environment = environmentOf(context);
    const current = await findProduct(environment.id, input.id, {
      lock: true,
      deleted: 'only',
      field: 'id',
    });
    const deletedAt = current.deleted_at as Date;
    const now = deps.now();
    if (now.getTime() - deletedAt.getTime() > PRODUCT_RESTORE_DAYS * DAY_MS) {
      throw productError('RESTORE_WINDOW_EXPIRED', 'id');
    }
    const warnings: Warnings = [];

    // BR-F07-49: a slug or SKU taken meanwhile gets a `-restored` suffix.
    const changes: Partial<typeof schema.product.$inferInsert> = {
      deleted_at: null,
      deleted_by_type: null,
      deleted_by_id: null,
      status: 'draft',
      status_changed_at: now,
      archived_at: null,
    };
    if (await service.slugTaken(environment.id, current.slug, current.id)) {
      changes.slug = await service.generateSlug(
        environment.id,
        current.slug,
        current.id,
        '-restored',
      );
      warnings.push({ code: 'SLUG_SUFFIXED', field: 'slug', details: { slug: changes.slug } });
    }
    if (
      current.external_reference !== null &&
      (await service.externalReferenceTaken(environment.id, current.external_reference, current.id))
    ) {
      changes.external_reference = null;
      warnings.push({ code: 'EXTERNAL_REFERENCE_CLEARED', field: 'external_reference' });
    }

    const variants = await db
      .select()
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, current.id),
          eq(schema.productVariant.deleted_at, deletedAt),
        ),
      )
      .orderBy(schema.productVariant.sort_order)
      .for('update');
    const restored: schema.ProductVariantRow[] = [];
    for (const variant of variants) {
      const columns: Partial<typeof schema.productVariant.$inferInsert> = {
        deleted_at: null,
        deleted_by_type: null,
        deleted_by_id: null,
      };
      if (variant.sku !== null) {
        const taken = async (candidate: string) => {
          const found = await db.execute(sql`select 1 from product_variant
            where environment_id = ${environment.id} and sku = ${candidate}
              and deleted_at is null limit 1`);
          return found.rows.length > 0;
        };
        if (await taken(variant.sku)) {
          let n = 1;
          let candidate = `${variant.sku}-restored`;
          while (await taken(candidate)) {
            n += 1;
            candidate = `${variant.sku}-restored-${String(n)}`;
          }
          columns.sku = candidate;
          warnings.push({ code: 'SKU_SUFFIXED', field: 'sku', details: { sku: candidate } });
        }
      }
      if (variant.external_reference !== null) {
        const found = await db.execute(sql`select 1 from product_variant
          where environment_id = ${environment.id} and external_reference = ${variant.external_reference}
            and deleted_at is null limit 1`);
        if (found.rows.length > 0) columns.external_reference = null;
      }
      const [row] = await db
        .update(schema.productVariant)
        .set({
          ...columns,
          version: sql`${schema.productVariant.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.productVariant.id, variant.id))
        .returning();
      restored.push(row as schema.ProductVariantRow);
    }
    const count = restored.length;
    const defaultVariant =
      restored.find((variant) => variant.id === current.default_variant_id) ?? restored[0];
    const after = await service.patchProduct(
      context,
      current,
      {
        ...changes,
        available_variant_count: count,
        default_variant_id: defaultVariant?.id ?? null,
      },
      { audit: 'product.restore' },
    );
    await emit(context, 'product.restored', after.id, await service.snapshot(after));
    for (const [index, variant] of restored.entries()) {
      await emit(
        context,
        'variant.updated',
        variant.id,
        await service.variantSnapshot(variant, after),
        diffFields(variants[index] as object, variant, ['deleted_at', 'sku', 'external_reference']),
      );
    }
    return service.result(after, warnings, viewerOf(context));
  };

  const setDefaultVariant: OperationHandler<typeof productSetDefaultVariant> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    const variant = await findVariant(environment.id, input.variant, { field: 'variant' });
    if (variant.product_id !== product.id) throw invalid('variant', 'not_a_variant_of_the_product');
    const after =
      product.default_variant_id === variant.id
        ? product
        : await service.patchProduct(
            context,
            product,
            { default_variant_id: variant.id },
            { audit: 'product.update' },
          );
    return service.present(after, viewerOf(context));
  };

  const reorderVariants: OperationHandler<typeof productReorderVariants> = async (
    input,
    context,
  ) => {
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    const live = await db
      .select()
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, product.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .for('update');
    const ids: string[] = [];
    for (const [index, ref] of input.variant_ids.entries()) {
      const id =
        ref.startsWith('sku:') || ref.startsWith('ext:')
          ? (await findVariant(environment.id, ref, { field: `variant_ids[${String(index)}]` })).id
          : decodePublicId('var', ref);
      if (!id) throw invalid(`variant_ids[${String(index)}]`, 'invalid_reference');
      ids.push(id);
    }
    const expected = new Set(live.map((variant) => variant.id));
    if (
      ids.length !== expected.size ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !expected.has(id))
    ) {
      throw invalid('variant_ids', 'must_list_every_variant_once');
    }
    if (ids.length > MAX_VARIANTS_PER_PRODUCT) throw invalid('variant_ids', 'too_many');
    for (const [position, id] of ids.entries()) {
      const was = live.find((variant) => variant.id === id) as schema.ProductVariantRow;
      if (was.sort_order === position) continue;
      await db
        .update(schema.productVariant)
        .set({
          sort_order: position,
          version: sql`${schema.productVariant.version} + 1`,
          ...actorColumns(context),
        })
        .where(inArray(schema.productVariant.id, [id]));
    }
    // BR-F07-09: dense order; the product records one change (`variant_order`).
    const [row] = await db
      .update(schema.product)
      .set({ version: sql`${schema.product.version} + 1`, ...actorColumns(context) })
      .where(eq(schema.product.id, product.id))
      .returning();
    const after = row as ProductRow;
    await writeAudit(deps.audit, context, {
      operation: 'product.reorder_variants',
      action: 'update',
      resource: { type: 'product', id: after.id, display: after.name },
      before: product,
      after,
      context: { variant_order: ids.map((id) => encodePublicId('var', id)) },
    });
    await emit(context, 'product.updated', after.id, await service.snapshot(after), {
      variant_order: [
        live
          .toSorted((a, b) => a.sort_order - b.sort_order)
          .map((variant) => encodePublicId('var', variant.id)),
        ids.map((id) => encodePublicId('var', id)),
      ],
    });
    return service.present(after, viewerOf(context));
  };

  return {
    create,
    get,
    update,
    delete: remove,
    restore,
    setDefaultVariant,
    reorderVariants,
    updateChannelListings,
    addMedia,
    updateMedia,
    removeMedia,
    reorderMedia,
    media,
    listings,
    activate,
    archive,
    unarchive,
    service,
    insertVariants,
  };
}

export type ProductHandlers = ReturnType<typeof productHandlers>;
