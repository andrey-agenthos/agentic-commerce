import { ApiError, encodePublicId } from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import type { AuditWriter } from '../audit/ports.js';

/** What products need of the store settings (F05 `store_settings`, F07 OQ-F07-03). */
export type CatalogSettings = {
  skuRequired: boolean;
  trackInventoryDefault: boolean;
  weightUnit: (typeof schema.WEIGHT_UNITS)[number];
  /** BR-F07-45; F05 has no such setting yet, so it defaults to true. */
  requireCategoryOnPublish: boolean;
  omnibusMode: 'off' | 'eu';
};

export interface CatalogSettingsReader {
  read(environmentId: string): Promise<CatalogSettings>;
}

/** Reads `store_settings` of the environment; defaults when the row is missing. */
export class DatabaseCatalogSettings implements CatalogSettingsReader {
  async read(environmentId: string): Promise<CatalogSettings> {
    const [row] = await db
      .select({
        catalog: schema.storeSettings.catalog_settings,
        weightUnit: schema.storeSettings.weight_unit,
      })
      .from(schema.storeSettings)
      .where(eq(schema.storeSettings.environment_id, environmentId))
      .limit(1);
    const catalog = (row?.catalog ?? {}) as Record<string, unknown>;
    return {
      skuRequired: catalog['sku_required'] === true,
      trackInventoryDefault: catalog['track_inventory_default'] !== false,
      weightUnit: row?.weightUnit ?? 'kg',
      requireCategoryOnPublish: catalog['require_category_on_publish'] !== false,
      omnibusMode: catalog['omnibus_mode'] === 'off' ? 'off' : 'eu',
    };
  }
}

// ---------------------------------------------------------------------------------------------
// F06 assignment service (F06.6, not built yet): the interface F07 builds against (F06 §8.1, §8.5)

export type AttributeOwner = { kind: 'product' | 'variant'; id: string };
export type AttributeEntry = { attribute: string } & Record<string, unknown>;

/** One effectively required attribute an owner holds no value for (F06 §8.5). */
export type MissingAttribute = {
  /** The raw uuid of the product or variant. */
  owner: AttributeOwner;
  attribute: string;
  slug: string;
  name: string;
};

/** The selection axes of a variant's type and the values the variant holds for them (F06 §8.3). */
export type VariantSelection = {
  axes: number;
  /** `key` is the stable key of the value (`base62(atv id)`, or the canonical decimal). */
  pairs: { attributeId: string; key: string }[];
};

export interface AttributeAssignments {
  /**
   * Replaces the owner's values for the attributes in `entries`, in the caller's transaction.
   * Returns `{ field: [old, new] }` for the owner's change event.
   */
  set(
    owner: AttributeOwner,
    entries: readonly AttributeEntry[],
    context: OperationContext,
  ): Promise<Record<string, [unknown, unknown]>>;
  /** `missing_required` (§8.5) for each owner. */
  missingRequired(owners: readonly AttributeOwner[]): Promise<MissingAttribute[]>;
  /** The selection values of variants, by variant id. */
  selection(variantIds: readonly string[]): Promise<Map<string, VariantSelection>>;
}

/**
 * Stands in until F06.6: it stores no values, so every required attribute counts as missing and a
 * variant has none of its selection values. Writing values is refused rather than lost.
 */
export class PendingAttributeAssignments implements AttributeAssignments {
  set(
    _owner: AttributeOwner,
    entries: readonly AttributeEntry[],
  ): Promise<Record<string, [unknown, unknown]>> {
    if (entries.length > 0) {
      return Promise.reject(
        new ApiError({
          code: 'INVALID',
          field: 'attributes',
          details: { reason: 'attribute_assignment_unavailable' },
        }),
      );
    }
    return Promise.resolve({});
  }

  async missingRequired(owners: readonly AttributeOwner[]): Promise<MissingAttribute[]> {
    const out: MissingAttribute[] = [];
    for (const owner of owners) {
      const typeId = await typeOfOwner(owner);
      if (!typeId) continue;
      const table =
        owner.kind === 'product' ? schema.productTypeAttribute : schema.productTypeVariantAttribute;
      const rows = await db
        .select({
          id: schema.attribute.id,
          slug: schema.attribute.slug,
          name: schema.attribute.name,
        })
        .from(table)
        .innerJoin(schema.attribute, eq(schema.attribute.id, table.attribute_id))
        .where(
          and(
            eq(table.product_type_id, typeId),
            sql`coalesce(${table.value_required_override}, ${schema.attribute.value_required})
              ${owner.kind === 'variant' ? sql`or ${schema.productTypeVariantAttribute.is_variant_selection}` : sql``}`,
          ),
        )
        .orderBy(table.sort_order);
      for (const row of rows) {
        out.push({ owner, attribute: row.id, slug: row.slug, name: row.name });
      }
    }
    return out;
  }

  async selection(variantIds: readonly string[]): Promise<Map<string, VariantSelection>> {
    const out = new Map<string, VariantSelection>();
    if (variantIds.length === 0) return out;
    const rows = await db
      .select({
        id: schema.productVariant.id,
        axes: sql<number>`(select count(*) from product_type_variant_attribute a
          where a.product_type_id = ${schema.product.product_type_id} and a.is_variant_selection)::int`,
      })
      .from(schema.productVariant)
      .innerJoin(schema.product, eq(schema.product.id, schema.productVariant.product_id))
      .where(inArray(schema.productVariant.id, [...variantIds]));
    for (const row of rows) out.set(row.id, { axes: row.axes, pairs: [] });
    return out;
  }
}

async function typeOfOwner(owner: AttributeOwner): Promise<string | undefined> {
  if (owner.kind === 'product') {
    const [row] = await db
      .select({ typeId: schema.product.product_type_id })
      .from(schema.product)
      .where(eq(schema.product.id, owner.id))
      .limit(1);
    return row?.typeId;
  }
  const [row] = await db
    .select({ typeId: schema.product.product_type_id })
    .from(schema.productVariant)
    .innerJoin(schema.product, eq(schema.product.id, schema.productVariant.product_id))
    .where(eq(schema.productVariant.id, owner.id))
    .limit(1);
  return row?.typeId;
}

/** `{ owner, attribute, slug, name }` with prefixed ids, as `REQUIRED_ATTRIBUTES_MISSING` details. */
export const presentMissing = (item: MissingAttribute) => ({
  owner: encodePublicId(item.owner.kind === 'product' ? 'prd' : 'var', item.owner.id),
  attribute: encodePublicId('atr', item.attribute),
  slug: item.slug,
  name: item.name,
});

// ---------------------------------------------------------------------------------------------
// Publish gate hooks of modules that are not built yet (BR-F07-54, 56)

export interface PublishChecks {
  /** Digital variants among `variantIds` without a `digital_content` row. */
  digitalContentMissing(variantIds: readonly string[]): Promise<string[]>;
  /** Bundle variants among `variantIds` that F11 reports with no component. */
  bundlesWithoutComponents(variantIds: readonly string[]): Promise<string[]>;
}

/** Nothing is missing until the digital content and bundle modules exist. */
export class NoPublishChecks implements PublishChecks {
  digitalContentMissing(): Promise<string[]> {
    return Promise.resolve([]);
  }
  bundlesWithoutComponents(): Promise<string[]> {
    return Promise.resolve([]);
  }
}

// ---------------------------------------------------------------------------------------------
// Channel restriction (BR-F07-18)

/**
 * The channels the caller may read and write listings of, or `null` for all. F02 will give the
 * principal a channel scope per permission; until it does, the default reads the channel
 * restriction of the API key the call came with.
 */
export interface ChannelAccess {
  allowed(context: OperationContext): Promise<ReadonlySet<string> | null>;
}

export class KeyChannelAccess implements ChannelAccess {
  async allowed(context: OperationContext): Promise<ReadonlySet<string> | null> {
    const actor = context.principal.actor;
    if (actor.type !== 'api_key' || actor.id === null) return null;
    const [row] = await db
      .select({ ids: schema.apiKey.channel_ids })
      .from(schema.apiKey)
      .where(eq(schema.apiKey.id, actor.id))
      .limit(1);
    return row?.ids ? new Set(row.ids) : null;
  }
}

// ---------------------------------------------------------------------------------------------
// Asset usage (BR-F07-42)

/**
 * F09.5 `asset_usage`: the index of where an asset is referenced, which blocks hard deletes.
 * F07 reports the whole set of assets a product uses whenever its media change. The index is
 * not built yet, so the default does nothing.
 */
export interface AssetUsages {
  sync(
    entity: { type: 'product'; id: string },
    field: 'media',
    assetIds: readonly string[],
  ): Promise<void>;
}

export class NoAssetUsages implements AssetUsages {
  sync(): Promise<void> {
    return Promise.resolve();
  }
}

export type ProductDependencies = {
  assetUsages: AssetUsages;
  settings: CatalogSettingsReader;
  channels: ChannelAccess;
  assignments: AttributeAssignments;
  checks: PublishChecks;
  audit: AuditWriter;
  /** The clock, replaceable in tests. */
  now: () => Date;
};
