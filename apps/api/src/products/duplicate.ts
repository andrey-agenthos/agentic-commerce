import {
  ApiError,
  encodePublicId,
  MAX_SYNC_BULK,
  type productDuplicate,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationHandler } from '../gateway/handlers.js';
import { attributeIntegration } from './attribute-integration.js';
import { viewerOf, type ListingService } from './listings.js';
import type { AttributeOwner, MembershipField, ProductDependencies } from './ports.js';
import { createdColumns, type ProductService } from './service.js';
import { freeSlug, normalizeText, slugOf } from './rules.js';
import { emit, environmentOf, findProduct, Issues, omit, typeOf, writeAudit } from './support.js';
import { renderSku, validateSkuTemplate } from './templates.js';

type VariantRow = schema.ProductVariantRow;

/**
 * F07.9 `product.duplicate` (§8.9): a deep copy as a draft. Everything runs in the caller's
 * transaction; a copy of more than 100 variants goes to the bulk operation queue.
 */
export function productDuplicator(
  deps: ProductDependencies,
  service: ProductService,
  listings: ListingService,
) {
  const integration = attributeIntegration(deps);

  const duplicate: OperationHandler<typeof productDuplicate> = async (input, context) => {
    const environment = environmentOf(context);
    const source = await findProduct(environment.id, input.id, { lock: true, field: 'id' });
    const type = await typeOf(source.product_type_id);
    const name = normalizeText(input.name);
    if (name === '') throw new ApiError({ code: 'REQUIRED', field: 'name' });
    if (input.sku_strategy === 'template') {
      if (!input.sku_template) throw new ApiError({ code: 'REQUIRED', field: 'sku_template' });
      validateSkuTemplate(input.sku_template, new Set());
    }
    if (input.stock && !context.principal.permissions.has('inventory:adjust')) {
      throw new ApiError({
        code: 'PERMISSION_DENIED',
        field: 'stock',
        details: { required: ['inventory:adjust'] },
      });
    }

    const sourceVariants = await db
      .select()
      .from(schema.productVariant)
      .where(
        and(
          eq(schema.productVariant.product_id, source.id),
          sql`${schema.productVariant.deleted_at} is null`,
        ),
      )
      .orderBy(schema.productVariant.sort_order, schema.productVariant.id);
    const chosen = input.variants
      ? sourceVariants
      : sourceVariants.filter((variant) => variant.id === source.default_variant_id).slice(0, 1);
    if (chosen.length > MAX_SYNC_BULK) {
      const id = await deps.bulk.enqueue({
        kind: 'product_duplicate',
        payload: { ...input },
        environmentId: environment.id,
        actor: context.principal.actor,
        requestId: context.requestId,
      });
      return { product: null, bulk_operation: id };
    }

    const slug = await service.generateSlug(environment.id, slugOf(name));
    const issues = new Issues();
    const now = deps.now();
    const seo = input.seo;
    const [row] = await db
      .insert(schema.product)
      .values({
        environment_id: environment.id,
        product_type_id: source.product_type_id,
        name,
        slug,
        description: source.description,
        description_plaintext: source.description_plaintext,
        short_description: source.short_description,
        weight_grams: source.weight_grams,
        search_keywords: source.search_keywords,
        search_boost: source.search_boost,
        is_gift_card_physical: source.is_gift_card_physical,
        tax_class_id: source.tax_class_id,
        status: 'draft',
        status_changed_at: now,
        ...(input.categories ? { primary_category_id: source.primary_category_id } : {}),
        ...(input.brand ? { brand_id: source.brand_id } : {}),
        ...(seo
          ? {
              seo_title: source.seo_title,
              seo_description: source.seo_description,
              seo_keywords: source.seo_keywords,
              og_image_asset_id: source.og_image_asset_id,
              noindex: source.noindex,
              structured_data_overrides: source.structured_data_overrides,
            }
          : {}),
        ...(input.metadata
          ? { metadata: source.metadata, private_metadata: source.private_metadata }
          : {}),
        ...createdColumns(context),
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });

    // Variants: the SKU by strategy, barcodes only on request.
    const takenSku = async (candidate: string) => {
      const found = await db.execute(sql`select 1 from product_variant
        where environment_id = ${environment.id} and sku = ${candidate} and deleted_at is null limit 1`);
      return found.rows.length > 0;
    };
    const used = new Set<string>();
    const skuFor = async (variant: VariantRow, seq: number): Promise<string | null> => {
      if (input.sku_strategy === 'clear') return null;
      let candidate: string;
      if (input.sku_strategy === 'suffix') {
        if (variant.sku === null) return null;
        const base = `${variant.sku}-COPY`;
        candidate = base;
        let n = 1;
        while (used.has(candidate.toLowerCase()) || (await takenSku(candidate))) {
          n += 1;
          candidate = `${base}-${String(n)}`;
        }
      } else {
        candidate = renderSku(
          input.sku_template as string,
          {
            product: { slug, name, externalReference: null },
            typeSlug: type.slug,
            brandSlug: null,
            values: new Map(),
            seq,
          },
          'upper',
        );
        if (used.has(candidate.toLowerCase()) || (await takenSku(candidate))) {
          issues.add(
            new ApiError({ code: 'UNIQUE', field: 'sku_template', details: { sku: candidate } }),
          );
        }
      }
      used.add(candidate.toLowerCase());
      return candidate;
    };
    const variantValues: (typeof schema.productVariant.$inferInsert)[] = [];
    for (const [index, variant] of chosen.entries()) {
      variantValues.push({
        ...omit(variant, 'id', 'created_at', 'updated_at', 'version', 'deleted_at'),
        environment_id: environment.id,
        product_id: row.id,
        sku: await skuFor(variant, index + 1),
        sort_order: index,
        external_reference: null,
        ...(input.barcodes ? {} : { gtin: null, gtin_format: null, isbn: null, mpn: null }),
        ...(input.metadata ? {} : { metadata: {}, private_metadata: {} }),
        ...createdColumns(context),
      });
    }
    issues.throwIfAny();
    const inserted = await db.insert(schema.productVariant).values(variantValues).returning();
    const created = [...inserted].sort((a, b) => a.sort_order - b.sort_order);
    const variantMap = new Map<string, VariantRow>();
    for (const [index, variant] of chosen.entries()) {
      variantMap.set(variant.id, created[index] as VariantRow);
    }

    // F06 values, then the signatures.
    const pairs: { from: AttributeOwner; to: AttributeOwner }[] = [
      ...(input.attributes
        ? [
            {
              from: { kind: 'product' as const, id: source.id },
              to: { kind: 'product' as const, id: row.id },
            },
          ]
        : []),
      ...[...variantMap].map(([from, to]) => ({
        from: { kind: 'variant' as const, id: from },
        to: { kind: 'variant' as const, id: to.id },
      })),
    ];
    if (pairs.length > 0) await deps.assignments.copy(pairs, context);
    const selectionIssues = new Issues();
    await integration.settleSelection(
      type,
      row.id,
      created.map((variant, index) => ({ row: variant, prefix: `variants[${String(index)}]` })),
      selectionIssues,
    );
    selectionIssues.throwIfAny();

    // Media with the variant mapping, translations.
    if (input.media) {
      const media = await db
        .select()
        .from(schema.productMedia)
        .where(eq(schema.productMedia.product_id, source.id))
        .orderBy(schema.productMedia.sort_order, schema.productMedia.id);
      const mediaMap = new Map<string, string>();
      for (const item of media) {
        const [copy] = await db
          .insert(schema.productMedia)
          .values({
            ...omit(item, 'id', 'created_at', 'updated_at', 'version'),
            product_id: row.id,
            ...createdColumns(context),
          } as typeof schema.productMedia.$inferInsert)
          .returning({ id: schema.productMedia.id });
        mediaMap.set(item.id, (copy as { id: string }).id);
      }
      if (media.length > 0) {
        const translations = await db
          .select()
          .from(schema.productMediaTranslation)
          .where(
            inArray(
              schema.productMediaTranslation.product_media_id,
              media.map((item) => item.id),
            ),
          );
        if (translations.length > 0) {
          await db.insert(schema.productMediaTranslation).values(
            translations.map((item) => ({
              ...item,
              product_media_id: mediaMap.get(item.product_media_id) as string,
            })),
          );
        }
        if (variantMap.size > 0) {
          const links = await db
            .select()
            .from(schema.variantMedia)
            .where(inArray(schema.variantMedia.variant_id, [...variantMap.keys()]));
          const mapped = links.flatMap((link) => {
            const variant = variantMap.get(link.variant_id);
            const medium = mediaMap.get(link.product_media_id);
            return variant && medium
              ? [{ ...link, variant_id: variant.id, product_media_id: medium }]
              : [];
          });
          if (mapped.length > 0) await db.insert(schema.variantMedia).values(mapped);
        }
        await deps.assetUsages.sync({ type: 'product', id: row.id }, 'media', [
          ...new Set(media.map((item) => item.asset_id)),
        ]);
      }
    }
    if (input.translations) {
      const translations = await db
        .select()
        .from(schema.productTranslation)
        .where(eq(schema.productTranslation.product_id, source.id));
      for (const item of translations) {
        let localized = item.slug;
        if (localized !== null) {
          localized = await freeSlug(
            localized,
            async (candidate) => {
              const found = await db.execute(sql`select 1 from product_translation
                where environment_id = ${environment.id} and locale = ${item.locale}
                  and slug = ${candidate} limit 1`);
              return found.rows.length > 0;
            },
            '-copy',
          );
        }
        await db
          .insert(schema.productTranslation)
          .values({ ...item, product_id: row.id, slug: localized, updated_at: now });
      }
      if (variantMap.size > 0) {
        const variantTranslations = await db
          .select()
          .from(schema.productVariantTranslation)
          .where(inArray(schema.productVariantTranslation.variant_id, [...variantMap.keys()]));
        if (variantTranslations.length > 0) {
          await db.insert(schema.productVariantTranslation).values(
            variantTranslations.map((item) => ({
              ...item,
              variant_id: (variantMap.get(item.variant_id) as VariantRow).id,
            })),
          );
        }
      }
    }

    // The default variant and the counters.
    const defaultVariant =
      (source.default_variant_id ? variantMap.get(source.default_variant_id) : undefined) ??
      created[0];
    await db
      .update(schema.product)
      .set({
        default_variant_id: defaultVariant?.id ?? null,
        available_variant_count: created.length,
      })
      .where(eq(schema.product.id, row.id));
    await integration.refreshMissing(row.id);

    // Listings: unpublished, with their prices (history rows and events as for any new price).
    if (input.channel_listings) {
      const allowed = await deps.channels.allowed(context);
      const canReadCost = context.principal.permissions.has('products:read_cost');
      const productListings = (
        await db
          .select()
          .from(schema.productChannelListing)
          .where(eq(schema.productChannelListing.product_id, source.id))
      ).filter((listing) => !allowed || allowed.has(listing.channel_id));
      const listingMap = new Map<string, string>();
      for (const listing of productListings) {
        const [copy] = await db
          .insert(schema.productChannelListing)
          .values({
            environment_id: environment.id,
            product_id: row.id,
            channel_id: listing.channel_id,
            currency: listing.currency,
            is_published: false,
            published_at: null,
            unpublish_at: null,
            visible_in_listings: listing.visible_in_listings,
            available_for_purchase_at: listing.available_for_purchase_at,
            ...createdColumns(context),
          })
          .returning({ id: schema.productChannelListing.id });
        listingMap.set(listing.id, (copy as { id: string }).id);
      }
      if (listingMap.size > 0 && variantMap.size > 0) {
        const variantListings = await db
          .select()
          .from(schema.variantChannelListing)
          .where(inArray(schema.variantChannelListing.variant_id, [...variantMap.keys()]));
        for (const item of variantListings) {
          const target = variantMap.get(item.variant_id);
          const parent = listingMap.get(item.product_channel_listing_id);
          if (!target || !parent) continue;
          const [written] = await db
            .insert(schema.variantChannelListing)
            .values({
              environment_id: environment.id,
              variant_id: target.id,
              channel_id: item.channel_id,
              product_channel_listing_id: parent,
              currency: item.currency,
              price_amount: item.price_amount,
              compare_at_amount: item.compare_at_amount,
              cost_amount: canReadCost ? item.cost_amount : null,
              is_available_for_purchase: item.is_available_for_purchase,
              preorder_quantity_threshold: item.preorder_quantity_threshold,
              open_amount_min: item.open_amount_min,
              open_amount_max: item.open_amount_max,
              price_updated_at: item.price_amount === null ? null : now,
              ...createdColumns(context),
            })
            .returning();
          await listings.ledger.settle(context, {
            product: row,
            variant: target,
            channelId: item.channel_id,
            currency: item.currency,
            before: undefined,
            row: written,
          });
        }
      }
      for (const listing of productListings) {
        await listings.recomputePriceCache(row.id, listing.channel_id);
      }
    }

    const product = await findProduct(environment.id, encodePublicId('prd', row.id));
    await writeAudit(deps.audit, context, {
      operation: 'product.duplicate',
      action: 'create',
      resource: { type: 'product', id: product.id, display: product.name },
      after: product,
      context: { duplicated_from: encodePublicId('prd', source.id) },
    });
    await emit(context, 'product.created', product.id, {
      ...(await service.snapshot(product)),
      duplicated_from: encodePublicId('prd', source.id),
    });
    for (const variant of created) {
      await writeAudit(deps.audit, context, {
        operation: 'product.duplicate',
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

    // F08 memberships and F10 stock rows through their owners (they emit and audit their side).
    const memberships = await deps.memberships.of(source.id, context);
    const copies: [boolean, MembershipField][] = [
      [input.categories, 'additional_category_ids'],
      [input.tags, 'tag_ids'],
      [input.collections, 'collection_ids'],
    ];
    for (const [wanted, field] of copies) {
      const refs = memberships[field];
      if (wanted && refs.length > 0)
        await deps.memberships.change('add', field, row.id, refs, context);
    }
    if (input.stock && variantMap.size > 0) {
      await deps.stock.copyRows(
        [...variantMap].map(([from, to]) => ({ from, to: to.id })),
        context,
      );
    }
    const latest = await findProduct(environment.id, encodePublicId('prd', row.id));
    return { product: await service.present(latest, viewerOf(context)), bulk_operation: null };
  };

  return { duplicate };
}
