import { createHash } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  MAX_MEDIA_PER_PRODUCT,
  MAX_MEDIA_PER_VARIANT,
  productError,
} from '@commerce/contracts';
import { and, asc, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { lookupAssetFacts } from '../media/index.js';
import type { ProductDependencies } from './ports.js';
import { actorColumns, createdColumns } from './service.js';
import { emit, findVariant, invalid, Issues, writeAudit } from './support.js';

type ProductRow = schema.ProductRow;
type VariantRow = schema.ProductVariantRow;
type MediaRow = schema.ProductMediaRow;
type Role = schema.MediaRole;

/** §5.8: the kinds of asset each role takes. */
export const ROLE_ASSET_KINDS: Record<Role, readonly string[]> = {
  gallery: ['image', 'video', 'external_video', 'model_3d'],
  thumbnail: ['image'],
  hero: ['image', 'video', 'external_video'],
  swatch: ['image'],
  size_chart: ['image', 'document'],
  video: ['video', 'external_video'],
  model_3d: ['model_3d'],
};
/** §5.8: how many media of a role one product has. Gallery has no limit of its own. */
export const ROLE_LIMITS: Partial<Record<Role, number>> = {
  thumbnail: 1,
  hero: 1,
  swatch: 1,
  size_chart: 3,
  video: 20,
  model_3d: 5,
};
/** Kinds of asset that may be used while the pipeline still processes them (BR-F07-40). */
const PROCESSING_OK = ['video', 'external_video'];

export type MediaInput = {
  asset: string;
  role?: Role | undefined;
  alt?: string | null | undefined;
  caption?: string | null | undefined;
  sort_order?: number | undefined;
  is_hidden_from_gallery?: boolean | undefined;
  variants?: readonly string[] | undefined;
};
export type MediaTranslationInput = {
  locale: string;
  alt?: string | null | undefined;
  caption?: string | null | undefined;
  status?: 'draft' | 'published' | undefined;
  translated_by?: 'human' | 'machine' | undefined;
};
export type MediaUpdateInput = {
  media: string;
  role?: Role | undefined;
  alt?: string | null | undefined;
  caption?: string | null | undefined;
  is_hidden_from_gallery?: boolean | undefined;
  translations?: readonly MediaTranslationInput[] | undefined;
};

const mediaId = (uuid: string) => encodePublicId('pmd', uuid);

/**
 * Product and variant media (F07 §5.8–5.10, BR-F07-40…44): attaching library assets in roles,
 * their order, translations, and the subset a variant shows.
 */
export function mediaService(deps: ProductDependencies) {
  const loadMedia = (productRowId: string): Promise<MediaRow[]> =>
    db
      .select()
      .from(schema.productMedia)
      .where(eq(schema.productMedia.product_id, productRowId))
      .orderBy(asc(schema.productMedia.sort_order), asc(schema.productMedia.id));

  function roleLimitIssue(rows: readonly Pick<MediaRow, 'role'>[], field: string): ApiError[] {
    const problems: ApiError[] = [];
    if (rows.length > MAX_MEDIA_PER_PRODUCT) {
      problems.push(productError('MEDIA_LIMIT_EXCEEDED', field, { limit: MAX_MEDIA_PER_PRODUCT }));
    }
    for (const [role, limit] of Object.entries(ROLE_LIMITS) as [Role, number][]) {
      if (rows.filter((row) => row.role === role).length > limit) {
        problems.push(productError('MEDIA_LIMIT_EXCEEDED', field, { role, limit }));
      }
    }
    return problems;
  }

  /** Whether an asset may be used in a role: it exists, is ready and fits (BR-F07-40). */
  function assetProblem(
    fact: { kind: string; status: string; trashed: boolean } | undefined,
    role: Role,
    field: string,
  ): ApiError | undefined {
    if (!fact || fact.trashed) return new ApiError({ code: 'NOT_FOUND', field });
    const ready =
      fact.status === 'ready' ||
      (fact.status === 'processing' && PROCESSING_OK.includes(fact.kind));
    if (!ready) return invalid(field, 'asset_not_ready', { status: fact.status });
    if (!ROLE_ASSET_KINDS[role].includes(fact.kind)) {
      return productError('INVALID_MEDIA_ROLE', field, {
        role,
        asset_kind: fact.kind,
        allowed_kinds: ROLE_ASSET_KINDS[role],
      });
    }
    return undefined;
  }

  /** Registers the assets of the product as in use by it (BR-F07-42). */
  async function syncUsage(productRowId: string): Promise<void> {
    const rows = await loadMedia(productRowId);
    await deps.assetUsages.sync({ type: 'product', id: productRowId }, 'media', [
      ...new Set(rows.map((row) => row.asset_id)),
    ]);
  }

  /** Dense sort order 0…n−1 of the given sequence. */
  async function renumber(ordered: readonly MediaRow[], context: OperationContext): Promise<void> {
    for (const [position, row] of ordered.entries()) {
      if (row.sort_order === position) continue;
      await db
        .update(schema.productMedia)
        .set({
          sort_order: position,
          version: sql`${schema.productMedia.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.productMedia.id, row.id));
    }
  }

  async function touchProduct(context: OperationContext, product: ProductRow, operation: string) {
    const [after] = await db
      .update(schema.product)
      .set({ version: sql`${schema.product.version} + 1`, ...actorColumns(context) })
      .where(eq(schema.product.id, product.id))
      .returning();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'product', id: product.id, display: product.name },
      before: product,
      ...(after ? { after } : {}),
    });
    return after as ProductRow;
  }

  async function emitUpdated(
    context: OperationContext,
    productRowId: string,
    added: readonly string[],
    removed: readonly string[],
  ) {
    const rows = await loadMedia(productRowId);
    await emit(context, 'product.media.updated', productRowId, {
      product_id: encodePublicId('prd', productRowId),
      media: rows.map((row) => mediaId(row.id)),
      added: added.map(mediaId),
      removed: removed.map(mediaId),
    });
  }

  /** Variant ids (raw) of the references, which must all belong to the product. */
  async function variantsOf(
    environmentId: string,
    productRowId: string,
    refs: readonly string[],
    field: string,
  ): Promise<string[]> {
    const ids: string[] = [];
    for (const [index, ref] of refs.entries()) {
      const variant = await findVariant(environmentId, ref, {
        field: `${field}[${String(index)}]`,
      });
      if (variant.product_id !== productRowId) {
        throw new ApiError({ code: 'NOT_FOUND', field: `${field}[${String(index)}]` });
      }
      ids.push(variant.id);
    }
    return ids;
  }

  async function addToVariants(
    environmentId: string,
    mediaRowId: string,
    variantIds: readonly string[],
    field: string,
  ) {
    for (const variantId of variantIds) {
      const [count] = await db
        .select({ n: sql<string>`count(*)::text` })
        .from(schema.variantMedia)
        .where(eq(schema.variantMedia.variant_id, variantId));
      const next = Number(count?.n ?? 0);
      if (next >= MAX_MEDIA_PER_VARIANT) {
        throw productError('MEDIA_LIMIT_EXCEEDED', field, { limit: MAX_MEDIA_PER_VARIANT });
      }
      await db
        .insert(schema.variantMedia)
        .values({
          environment_id: environmentId,
          variant_id: variantId,
          product_media_id: mediaRowId,
          sort_order: next,
        })
        .onConflictDoNothing();
    }
  }

  // -------------------------------------------------------------------------------------------

  async function add(
    context: OperationContext,
    product: ProductRow,
    items: readonly MediaInput[],
  ): Promise<ProductRow> {
    const existing = await loadMedia(product.id);
    const issues = new Issues();
    const facts = await lookupAssetFacts(items.map((item) => item.asset));
    const planned: { item: MediaInput; asset: string; role: Role; variants: string[] }[] = [];
    for (const [index, item] of items.entries()) {
      const field = `items[${String(index)}]`;
      const role = item.role ?? 'gallery';
      const asset = decodePublicId('ast', item.asset);
      if (!asset) {
        issues.add(invalid(`${field}.asset`, 'invalid_reference'));
        continue;
      }
      const problem = assetProblem(facts.get(item.asset), role, `${field}.asset`);
      if (problem) {
        issues.add(problem);
        continue;
      }
      const taken =
        existing.some((row) => row.asset_id === asset && row.role === role) ||
        planned.some((entry) => entry.asset === asset && entry.role === role);
      if (taken) {
        issues.add(new ApiError({ code: 'UNIQUE', field: `${field}.asset` }));
        continue;
      }
      let variants: string[];
      try {
        variants = await variantsOf(
          product.environment_id,
          product.id,
          item.variants ?? [],
          `${field}.variants`,
        );
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        issues.add(error);
        continue;
      }
      planned.push({ item, asset, role, variants });
    }
    issues.throwIfAny();
    for (const problem of roleLimitIssue(
      [...existing, ...planned.map((entry) => ({ role: entry.role }))],
      'items',
    )) {
      issues.add(problem);
    }
    issues.throwIfAny();

    // Order: an explicit position inserts there, otherwise the media goes last.
    const inserted: MediaRow[] = [];
    const sequence: MediaRow[] = [...existing];
    for (const entry of planned) {
      const [row] = await db
        .insert(schema.productMedia)
        .values({
          environment_id: product.environment_id,
          product_id: product.id,
          asset_id: entry.asset,
          role: entry.role,
          sort_order: sequence.length,
          alt: entry.item.alt ?? null,
          caption: entry.item.caption ?? null,
          is_hidden_from_gallery: entry.item.is_hidden_from_gallery ?? false,
          ...createdColumns(context),
        })
        .returning();
      if (!row) continue;
      inserted.push(row);
      const position = Math.min(entry.item.sort_order ?? sequence.length, sequence.length);
      sequence.splice(position, 0, row);
      await addToVariants(product.environment_id, row.id, entry.variants, 'items.variants');
    }
    await renumber(sequence, context);
    await syncUsage(product.id);
    const after = await touchProduct(context, product, 'product.add_media');
    await emitUpdated(
      context,
      product.id,
      inserted.map((row) => row.id),
      [],
    );
    return after;
  }

  async function update(
    context: OperationContext,
    product: ProductRow,
    input: MediaUpdateInput,
  ): Promise<ProductRow> {
    const id = decodePublicId('pmd', input.media);
    const rows = await loadMedia(product.id);
    const row = rows.find((candidate) => candidate.id === id);
    if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'media' });
    const issues = new Issues();

    const role = input.role ?? row.role;
    if (role !== row.role) {
      const facts = await lookupAssetFacts([encodePublicId('ast', row.asset_id)]);
      const problem = assetProblem(facts.get(encodePublicId('ast', row.asset_id)), role, 'role');
      if (problem) issues.add(problem);
      else if (
        rows.some(
          (other) => other.id !== row.id && other.asset_id === row.asset_id && other.role === role,
        )
      ) {
        issues.add(new ApiError({ code: 'UNIQUE', field: 'role' }));
      } else {
        for (const limit of roleLimitIssue(
          rows.map((other) => (other.id === row.id ? { role } : other)),
          'role',
        )) {
          issues.add(limit);
        }
      }
    }

    const locales =
      input.translations && input.translations.length > 0
        ? new Set(
            (
              await db
                .select({ locale: schema.environmentLocale.locale })
                .from(schema.environmentLocale)
            ).map((entry) => entry.locale),
          )
        : new Set<string>();
    for (const [index, translation] of (input.translations ?? []).entries()) {
      if (!locales.has(translation.locale)) {
        issues.add(invalid(`translations[${String(index)}].locale`, 'unknown_locale'));
      }
    }
    issues.throwIfAny();

    const alt = input.alt === undefined ? row.alt : input.alt;
    const caption = input.caption === undefined ? row.caption : input.caption;
    await db
      .update(schema.productMedia)
      .set({
        role,
        alt,
        caption,
        is_hidden_from_gallery: input.is_hidden_from_gallery ?? row.is_hidden_from_gallery,
        version: sql`${schema.productMedia.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.productMedia.id, row.id));
    for (const translation of input.translations ?? []) {
      const values = {
        alt: translation.alt ?? null,
        caption: translation.caption ?? null,
        translated_by: translation.translated_by ?? 'human',
        status: translation.status ?? 'published',
        source_hash: createHash('sha256')
          .update(JSON.stringify([alt, caption]))
          .digest('hex'),
        updated_at: deps.now(),
        updated_by_type: context.principal.actor
          .type as (typeof schema.productMediaTranslation.$inferInsert)['updated_by_type'],
        updated_by_id: context.principal.actor.id,
      };
      await db
        .insert(schema.productMediaTranslation)
        .values({
          environment_id: product.environment_id,
          product_media_id: row.id,
          locale: translation.locale,
          ...values,
        })
        .onConflictDoUpdate({
          target: [
            schema.productMediaTranslation.product_media_id,
            schema.productMediaTranslation.locale,
          ],
          set: values,
        });
    }
    await syncUsage(product.id);
    const after = await touchProduct(context, product, 'product.update_media');
    await emitUpdated(context, product.id, [], []);
    return after;
  }

  async function remove(
    context: OperationContext,
    product: ProductRow,
    refs: readonly string[],
  ): Promise<ProductRow> {
    const rows = await loadMedia(product.id);
    const doomed = new Set<string>();
    for (const [index, ref] of refs.entries()) {
      const id = decodePublicId('pmd', ref);
      if (!id || !rows.some((row) => row.id === id)) {
        throw new ApiError({ code: 'NOT_FOUND', field: `media_ids[${String(index)}]` });
      }
      doomed.add(id);
    }
    await db.delete(schema.productMedia).where(inArray(schema.productMedia.id, [...doomed]));
    await renumber(
      rows.filter((row) => !doomed.has(row.id)),
      context,
    );
    await syncUsage(product.id);
    const after = await touchProduct(context, product, 'product.remove_media');
    await emitUpdated(context, product.id, [], [...doomed]);
    return after;
  }

  async function reorder(
    context: OperationContext,
    product: ProductRow,
    refs: readonly string[],
  ): Promise<ProductRow> {
    const rows = await loadMedia(product.id);
    const ids = refs.map((ref) => decodePublicId('pmd', ref));
    const known = new Set(rows.map((row) => row.id));
    if (
      ids.length !== known.size ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => id === undefined || !known.has(id))
    ) {
      throw invalid('media_ids', 'must_list_every_media_once');
    }
    const byId = new Map(rows.map((row) => [row.id, row]));
    await renumber(
      ids.map((id) => byId.get(id as string) as MediaRow),
      context,
    );
    const after = await touchProduct(context, product, 'product.reorder_media');
    await emitUpdated(context, product.id, [], []);
    return after;
  }

  /** `variant.set_media`: the variant shows exactly these product media, in this order. */
  async function setVariantMedia(
    context: OperationContext,
    product: ProductRow,
    variant: VariantRow,
    refs: readonly string[],
  ): Promise<{ before: string[]; after: string[] }> {
    const rows = await loadMedia(product.id);
    const known = new Set(rows.map((row) => row.id));
    const ids: string[] = [];
    for (const [index, ref] of refs.entries()) {
      const id = decodePublicId('pmd', ref);
      if (!id) throw invalid(`product_media_ids[${String(index)}]`, 'invalid_reference');
      // Media of another product, or none at all: the variant cannot show it (BR-F07-41).
      if (!known.has(id)) {
        throw productError('MEDIA_NOT_IN_PRODUCT', `product_media_ids[${String(index)}]`);
      }
      ids.push(id);
    }
    if (new Set(ids).size !== ids.length) throw invalid('product_media_ids', 'duplicate');
    if (ids.length > MAX_MEDIA_PER_VARIANT) {
      throw productError('MEDIA_LIMIT_EXCEEDED', 'product_media_ids', {
        limit: MAX_MEDIA_PER_VARIANT,
      });
    }
    const before = (
      await db
        .select()
        .from(schema.variantMedia)
        .where(eq(schema.variantMedia.variant_id, variant.id))
        .orderBy(asc(schema.variantMedia.sort_order))
    ).map((row) => mediaId(row.product_media_id));
    await db.delete(schema.variantMedia).where(eq(schema.variantMedia.variant_id, variant.id));
    for (const [position, id] of ids.entries()) {
      await db.insert(schema.variantMedia).values({
        environment_id: variant.environment_id,
        variant_id: variant.id,
        product_media_id: id,
        sort_order: position,
      });
    }
    const after = ids.map(mediaId);
    await db
      .update(schema.productVariant)
      .set({ version: sql`${schema.productVariant.version} + 1`, ...actorColumns(context) })
      .where(and(eq(schema.productVariant.id, variant.id)));
    await writeAudit(deps.audit, context, {
      operation: 'variant.set_media',
      action: 'update',
      resource: {
        type: 'product_variant',
        id: variant.id,
        display: variant.sku ?? product.name,
        parent: { type: 'product', id: product.id },
      },
      context: { media: after },
    });
    return { before, after };
  }

  return { add, update, remove, reorder, setVariantMedia, loadMedia, syncUsage };
}
export type MediaService = ReturnType<typeof mediaService>;
