import {
  ApiError,
  attributeError,
  decodePublicId,
  encodePublicId,
  MAX_GENERATED_COMBINATIONS,
  MAX_SYNC_GENERATED,
  MAX_VARIANTS_PER_PRODUCT,
  PRODUCT_ERRORS,
  productError,
  type GeneratePlanRow,
  type productVariantsGenerate,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { findAttribute } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { attributeIntegration } from './attribute-integration.js';
import type { ListingService } from './listings.js';
import type { ProductDependencies, ResolvedAxis, ResolvedAxisValue } from './ports.js';
import { selectionSignature } from './rules.js';
import { createdColumns, type ProductService } from './service.js';
import {
  emit,
  environmentOf,
  findProduct,
  invalid,
  Issues,
  typeOf,
  writeAudit,
} from './support.js';
import {
  renderName,
  renderSku,
  validateNameTemplate,
  validateSkuTemplate,
  type TemplateValues,
} from './templates.js';
import { variantColumns } from './variant-fields.js';

type Input = Parameters<OperationHandler<typeof productVariantsGenerate>>[0];

/** The error of a plan row, with the catalog message where F07 owns the code. */
function rowError(code: 'SKU_CONFLICT' | 'DUPLICATE_VARIANT_COMBINATION', details: object) {
  return {
    code,
    ...(code === 'SKU_CONFLICT' ? { message: PRODUCT_ERRORS.SKU_CONFLICT.message.source } : {}),
    details: details as Record<string, unknown>,
  };
}

/** The selection attributes of a type in axis order. */
export async function selectionAttributes(typeId: string) {
  return db
    .select({
      id: schema.attribute.id,
      slug: schema.attribute.slug,
      name: schema.attribute.name,
    })
    .from(schema.productTypeVariantAttribute)
    .innerJoin(
      schema.attribute,
      eq(schema.attribute.id, schema.productTypeVariantAttribute.attribute_id),
    )
    .where(
      and(
        eq(schema.productTypeVariantAttribute.product_type_id, typeId),
        eq(schema.productTypeVariantAttribute.is_variant_selection, true),
      ),
    )
    .orderBy(schema.productTypeVariantAttribute.sort_order, schema.attribute.id);
}

/**
 * F07.8 `product.variants_generate` (§8.3): the Cartesian product of the axis values, planned
 * against the variants that exist, then created in the caller's transaction.
 */
export function variantGenerator(
  deps: ProductDependencies,
  service: ProductService,
  listings: ListingService,
) {
  const integration = attributeIntegration(deps);

  const generate: OperationHandler<typeof productVariantsGenerate> = async (
    input: Input,
    context,
  ) => {
    const environment = environmentOf(context);
    const product = await findProduct(environment.id, input.product, {
      lock: true,
      field: 'product',
    });
    const type = await typeOf(product.product_type_id);
    if (!type.has_variants) throw productError('PRODUCT_TYPE_HAS_NO_VARIANTS', 'product');

    // The axes are exactly the selection attributes of the type.
    const selection = await selectionAttributes(type.id);
    const axisAttributes: { id: string; slug: string; name: string; index: number }[] = [];
    for (const [index, axis] of input.axes.entries()) {
      const attribute = await findAttribute(environment.id, axis.attribute, {
        field: `axes[${String(index)}].attribute`,
      });
      axisAttributes.push({ id: attribute.id, slug: attribute.slug, name: attribute.name, index });
    }
    const given = new Set(axisAttributes.map((axis) => axis.id));
    const wanted = new Set(selection.map((attribute) => attribute.id));
    const missing = selection.filter((attribute) => !given.has(attribute.id));
    const extra = axisAttributes.filter(
      (axis, position) =>
        !wanted.has(axis.id) ||
        given.size !== axisAttributes.length ||
        axisAttributes.findIndex((other) => other.id === axis.id) !== position,
    );
    if (missing.length > 0 || extra.length > 0) {
      throw productError('AXES_MUST_COVER_SELECTION_ATTRIBUTES', 'axes', {
        missing: missing.map((attribute) => attribute.slug),
        extra: extra.map((axis) => axis.slug),
      });
    }

    // Templates are checked before any work.
    const selectionSlugs = new Set(selection.map((attribute) => attribute.slug));
    if (input.sku_template) validateSkuTemplate(input.sku_template, selectionSlugs);
    const nameTemplate = input.name_template ?? type.variant_name_template ?? null;
    if (nameTemplate) {
      validateNameTemplate(nameTemplate, selectionSlugs);
    }
    const settings = await deps.settings.read(environment.id);
    if (settings.skuRequired && !input.sku_template) {
      throw new ApiError({ code: 'REQUIRED', field: 'sku_template' });
    }
    const defaults = input.defaults ?? {};
    if (
      (defaults.stock?.length ?? 0) > 0 &&
      !context.principal.permissions.has('inventory:adjust')
    ) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'defaults.stock',
        details: { required: ['inventory:adjust'] },
      });
    }
    if (
      (defaults.channel_listings ?? []).some((item) => item.cost !== undefined) &&
      !context.principal.permissions.has('products:read_cost')
    ) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'defaults.channel_listings',
        details: { required: ['products:read_cost'] },
      });
    }

    // Resolve each axis (planning: nothing is created yet), dropping repeated values.
    const ordered = selection.map((attribute) => {
      const axisIndex = axisAttributes.find((axis) => axis.id === attribute.id)?.index as number;
      return { attribute, axisIndex };
    });
    type PlannedAxis = {
      attribute: { id: string; slug: string; name: string };
      axisIndex: number;
      kept: number[];
      resolved: ResolvedAxis;
      values: ResolvedAxisValue[];
    };
    const axes: PlannedAxis[] = [];
    for (const { attribute, axisIndex } of ordered) {
      const axis = input.axes[axisIndex] as Input['axes'][number];
      const resolved = await deps.assignments.resolveAxis(axis, context, { create: false });
      const seen = new Set<string>();
      const kept: number[] = [];
      for (const [position, value] of resolved.values.entries()) {
        const identity = value.key ?? `new:${value.slug}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        kept.push(position);
      }
      axes.push({
        attribute,
        axisIndex,
        kept,
        resolved,
        values: kept.map((position) => resolved.values[position] as ResolvedAxisValue),
      });
    }
    const total = axes.reduce((count, axis) => count * axis.values.length, 1);
    if (total > MAX_GENERATED_COMBINATIONS) {
      throw invalid('axes', 'too_many_combinations', {
        limit: MAX_GENERATED_COMBINATIONS,
        count: total,
      });
    }

    // The plan, axis 1 major.
    const live = await db
      .select({
        sku: schema.productVariant.sku,
        signature: schema.productVariant.selection_signature,
        sort: schema.productVariant.sort_order,
      })
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, product.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      );
    const existingSignatures = new Set(
      live.flatMap((row) => (row.signature ? [row.signature] : [])),
    );
    const environmentSkus = async (candidate: string) => {
      const found = await db
        .select({ id: schema.productVariant.id })
        .from(schema.productVariant)
        .where(
          and(
            eq(schema.productVariant.environment_id, environment.id),
            sql`${schema.productVariant.deleted_at} is null and ${schema.productVariant.sku} = ${candidate}`,
          ),
        )
        .limit(1);
      return found[0]?.id;
    };

    const combos: ResolvedAxisValue[][] = [[]];
    for (const axis of axes) {
      const next: ResolvedAxisValue[][] = [];
      for (const prefix of combos) for (const value of axis.values) next.push([...prefix, value]);
      combos.splice(0, combos.length, ...next);
    }
    const excluded = new Set((input.exclude ?? []).map((entry) => entry.toLowerCase()));
    const plannedSkus = new Set<string>();
    const order = selection.map((attribute) => attribute.slug);
    let seq = live.length;
    const plan: GeneratePlanRow[] = [];
    const planCombos: ResolvedAxisValue[][] = [];
    const planKeys: string[] = [];
    for (const combo of combos) {
      const comboKey = combo.map((value) => value.slug).join('/');
      const values: TemplateValues = new Map(
        combo.map((value, position) => [
          (axes[position] as PlannedAxis).attribute.slug,
          { slug: value.slug, code: value.code, name: value.name },
        ]),
      );
      const comboRow = combo.map((value, position) => {
        const axis = axes[position] as PlannedAxis;
        return {
          attribute: axis.attribute.slug,
          attribute_name: axis.attribute.name,
          value: value.slug,
          value_name: value.name,
          is_new: value.isNew,
        };
      });
      const signature = combo.some((value) => value.key === null)
        ? null
        : selectionSignature(
            combo.map((value, position) => ({
              attributeId: (axes[position] as PlannedAxis).attribute.id,
              key: value.key as string,
            })),
          );
      if (signature !== null && existingSignatures.has(signature)) {
        if (excluded.has(comboKey.toLowerCase())) continue;
        plan.push({
          combo: comboRow,
          action: input.skip_existing ? 'skip_existing' : 'error',
          sku: null,
          name: null,
          error: input.skip_existing ? null : rowError('DUPLICATE_VARIANT_COMBINATION', {}),
        });
        planCombos.push(combo);
        planKeys.push(comboKey);
        continue;
      }
      seq += 1;
      const sku = input.sku_template
        ? renderSku(
            input.sku_template,
            {
              product: {
                slug: product.slug,
                name: product.name,
                externalReference: product.external_reference,
              },
              typeSlug: type.slug,
              brandSlug: null,
              values,
              seq,
            },
            input.sku_case,
          )
        : null;
      if (
        excluded.has(comboKey.toLowerCase()) ||
        (sku !== null && excluded.has(sku.toLowerCase()))
      ) {
        continue;
      }
      const name = renderName(nameTemplate, {
        productName: product.name,
        sku,
        values,
        order,
      });
      let error: GeneratePlanRow['error'] = null;
      if (sku !== null) {
        const conflicting = plannedSkus.has(sku.toLowerCase())
          ? 'plan'
          : await environmentSkus(sku);
        if (conflicting) {
          error = rowError('SKU_CONFLICT', {
            sku,
            ...(conflicting === 'plan'
              ? { within_plan: true }
              : { conflicting_variant: encodePublicId('var', conflicting) }),
          });
        } else plannedSkus.add(sku.toLowerCase());
      }
      plan.push({
        combo: comboRow,
        action: error ? 'error' : 'create',
        sku,
        name: name === '' ? null : name,
        error,
      });
      planCombos.push(combo);
      planKeys.push(comboKey);
    }

    const summary = {
      create: plan.filter((row) => row.action === 'create').length,
      skip_existing: plan.filter((row) => row.action === 'skip_existing').length,
      error: plan.filter((row) => row.action === 'error').length,
    };
    const newValues = axes.flatMap((axis) =>
      axis.values
        .filter((value) => value.isNew)
        .map((value) => ({ attribute: axis.attribute.slug, name: value.name })),
    );
    const current = live.length;
    if (current + summary.create > MAX_VARIANTS_PER_PRODUCT) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        field: 'axes',
        details: { limit: MAX_VARIANTS_PER_PRODUCT },
      });
    }
    const skipped = plan.flatMap((row, index) =>
      row.action === 'skip_existing' ? [planKeys[index] as string] : [],
    );
    if (input.dry_run) {
      return {
        dry_run: true,
        plan,
        summary,
        new_values: newValues,
        created: [],
        skipped,
        bulk_operation: null,
      };
    }
    if (summary.error > 0 && !input.skip_errors) {
      const issues = new Issues();
      for (const [index, row] of plan.entries()) {
        if (row.action !== 'error' || !row.error) continue;
        issues.add(
          row.error.code === 'SKU_CONFLICT'
            ? productError('SKU_CONFLICT', `plan[${String(index)}].sku`, row.error.details)
            : attributeError('DUPLICATE_VARIANT_COMBINATION', `plan[${String(index)}]`),
        );
      }
      issues.throwIfAny();
    }
    const toCreate = plan.flatMap((row, index) =>
      row.action === 'create' ? [{ row, combo: planCombos[index] as ResolvedAxisValue[] }] : [],
    );
    if (toCreate.length > MAX_SYNC_GENERATED) {
      const id = await deps.bulk.enqueue({
        kind: 'variant_generate',
        payload: { ...input, dry_run: false },
        environmentId: environment.id,
        actor: context.principal.actor,
        requestId: context.requestId,
      });
      return {
        dry_run: false,
        plan,
        summary,
        new_values: newValues,
        created: [],
        skipped,
        bulk_operation: id,
      };
    }
    if (toCreate.length === 0) {
      return {
        dry_run: false,
        plan,
        summary,
        new_values: newValues,
        created: [],
        skipped,
        bulk_operation: null,
      };
    }

    // Create the new values, then the variants.
    const finalAxes: ResolvedAxis['values'][] = [];
    for (const axis of axes) {
      const wantedValues = axis.kept.map(
        (position) => (input.axes[axis.axisIndex] as Input['axes'][number]).values[position],
      ) as Input['axes'][number]['values'];
      if (axis.values.some((value) => value.isNew)) {
        const resolved = await deps.assignments.resolveAxis(
          {
            attribute: (input.axes[axis.axisIndex] as Input['axes'][number]).attribute,
            values: wantedValues,
          },
          context,
          { create: true },
        );
        finalAxes.push(resolved.values);
      } else finalAxes.push(axis.values);
    }
    const valueAt = (comboIndex: number, axisPosition: number): ResolvedAxisValue => {
      const axis = axes[axisPosition] as PlannedAxis;
      const planned = (planCombos[comboIndex] as ResolvedAxisValue[])[
        axisPosition
      ] as ResolvedAxisValue;
      const position = axis.values.indexOf(planned);
      return (finalAxes[axisPosition] as ResolvedAxis['values'])[position] as ResolvedAxisValue;
    };
    const comboIndexOf = new Map<GeneratePlanRow, number>(plan.map((row, index) => [row, index]));

    const [last] = await db
      .select({ n: sql<string>`coalesce(max(${schema.productVariant.sort_order}), -1)::text` })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${product.id} and ${schema.productVariant.deleted_at} is null`,
      );
    const baseSort = Number(last?.n ?? -1) + 1;
    const issues = new Issues();
    const columns = toCreate.map(({ row }, index) =>
      variantColumns(
        {
          ...(row.sku === null ? {} : { sku: row.sku }),
          ...(nameTemplate && row.name ? { name: row.name } : {}),
          ...(defaults.weight === undefined ? {} : { weight: defaults.weight }),
          ...(defaults.track_inventory === undefined
            ? {}
            : { track_inventory: defaults.track_inventory }),
        },
        { prefix: `plan[${String(index)}]`, type, settings, now: deps.now(), issues },
      ),
    );
    issues.throwIfAny();
    const rows = await db
      .insert(schema.productVariant)
      .values(
        columns.map((column, index) => ({
          ...column,
          environment_id: environment.id,
          product_id: product.id,
          sort_order: baseSort + index,
          ...createdColumns(context),
        })),
      )
      .returning();
    const variants = [...rows].sort((a, b) => a.sort_order - b.sort_order);

    for (const [index, variant] of variants.entries()) {
      const planIndex = comboIndexOf.get(
        (toCreate[index] as (typeof toCreate)[number]).row,
      ) as number;
      const entries = [
        ...axes.map((_axis, position) => valueAt(planIndex, position).entry),
        ...(defaults.variant_attributes ?? []),
      ];
      await integration.setValues(context, { kind: 'variant', id: variant.id }, entries, {
        create: true,
      });
    }
    const selectionIssues = new Issues();
    await integration.settleSelection(
      type,
      product.id,
      variants.map((variant, index) => ({ row: variant, prefix: `plan[${String(index)}]` })),
      selectionIssues,
    );
    selectionIssues.throwIfAny();
    await integration.refreshMissing(product.id);

    // The product after the variants: count, default variant, one `product.updated`.
    const count = await service.countVariants(product.id);
    const [first] = await db
      .select({ id: schema.productVariant.id })
      .from(schema.productVariant)
      .where(
        sql`${schema.productVariant.product_id} = ${product.id} and ${schema.productVariant.deleted_at} is null`,
      )
      .orderBy(schema.productVariant.sort_order, schema.productVariant.id)
      .limit(1);
    const updated = await service.patchProduct(
      context,
      product,
      {
        available_variant_count: count,
        default_variant_id: product.default_variant_id ?? first?.id ?? null,
      },
      { audit: 'product.variants_generate', extraChanges: { variants_count: [current, count] } },
    );
    for (const variant of variants) {
      await writeAudit(deps.audit, context, {
        operation: 'product.variants_generate',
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
        await service.variantSnapshot(variant, updated),
      );
    }

    // Prices (history source `bulk`) and stock.
    const channelRefs = (defaults.channel_listings ?? []).map((item) => item.channel);
    for (const [position, ref] of channelRefs.entries()) {
      const channelId = decodePublicId('chn', ref);
      if (!channelId) {
        throw new ApiError({
          code: 'NOT_FOUND',
          field: `defaults.channel_listings[${String(position)}].channel`,
        });
      }
      const [listing] = await db
        .select({ id: schema.productChannelListing.id })
        .from(schema.productChannelListing)
        .where(
          and(
            eq(schema.productChannelListing.product_id, product.id),
            eq(schema.productChannelListing.channel_id, channelId),
          ),
        )
        .limit(1);
      if (!listing) {
        await listings.updateProductListings(
          context,
          updated,
          { add_or_update: [{ channel: ref }] },
          { field: 'defaults.channel_listings', operation: 'product.variants_generate' },
        );
      }
    }
    if (channelRefs.length > 0) {
      for (const variant of variants) {
        await listings.updateVariantListings(
          context,
          updated,
          variant,
          {
            add_or_update: (defaults.channel_listings ?? []).map((item) => ({
              channel: item.channel,
              price: item.price ?? null,
              compare_at: item.compare_at ?? null,
              ...(item.cost === undefined ? {} : { cost: item.cost }),
            })),
          },
          {
            field: 'defaults.channel_listings',
            operation: 'product.variants_generate',
            source: 'bulk',
          },
        );
      }
    }
    for (const variant of variants) {
      for (const item of defaults.stock ?? []) {
        await deps.stock.set(variant.id, item.warehouse, item.quantity, 'initial', context);
      }
    }
    return {
      dry_run: false,
      plan,
      summary,
      new_values: newValues,
      created: variants.map((variant) => encodePublicId('var', variant.id)),
      skipped,
      bulk_operation: null,
    };
  };

  return { generate };
}
