import {
  ApiError,
  encodePublicId,
  type AssignedAttribute,
  type StorefrontStock,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql, type SQL } from '@commerce/db';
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

/** `page` is F21's: pages hold values through the same service (F06 §8.1). */
export type AttributeOwner = { kind: 'product' | 'variant' | 'page'; id: string };
export type AttributeEntry = { attribute: string } & Record<string, unknown>;

/** One effectively required attribute an owner holds no value for (F06 §8.5). */
export type MissingAttribute = {
  /** The raw uuid of the product, variant or page. */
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

/** A selection axis as the storefront shows it, with the values the product's variants hold (F06 §8.3, §9). */
export type StorefrontAxis = {
  slug: string;
  name: string;
  inputType: string;
  /** F06 `selection_display`. */
  display: string;
  values: { slug: string; name: string; swatchHex: string | null }[];
};

/** The selection axes of a product's variants and what each variant holds, by attribute slug. */
export type StorefrontSelection = {
  axes: StorefrontAxis[];
  /** Variant uuid to `{ attribute slug: value slug }`. */
  byVariant: Map<string, Record<string, string>>;
};

/** A value of a storefront-visible attribute of a product or variant. */
export type StorefrontAttribute = {
  attribute: {
    slug: string;
    name: string;
    inputType: string;
    group: string | null;
    /** The group as the group_by projection shows it (F06 §9.1). */
    groupInfo?: { slug: string; name: string; description: string | null; sort: number } | null;
    unit?: string | null;
    helpText?: string | null;
    isVariantSelection?: boolean;
    selectionDisplay?: string | null;
    required?: boolean;
    /** F06 (B1A.4): a key specification of the product type. */
    keySpec?: boolean;
    /** F06 (B1A.4): shown as a chip or flag. */
    badge?: boolean;
  };
  /** `slug` and `name` plus the fields of the input type (F06 §9.1 table). */
  values: ({ slug: string | null; name: string } & Record<string, unknown>)[];
  displayValue?: string;
};

/** §9.1 `group_by: attribute_group`: groups by sort, attributes in their order, ungrouped last. */
export function groupAttributes(attributes: readonly StorefrontAttribute[]) {
  const groups = new Map<
    string | null,
    {
      group: NonNullable<StorefrontAttribute['attribute']['groupInfo']> | null;
      sort: number;
      attributes: StorefrontAttribute[];
    }
  >();
  for (const attribute of attributes) {
    const facts = attribute.attribute.groupInfo ?? null;
    const key = facts?.slug ?? null;
    const entry = groups.get(key) ?? {
      group: facts,
      sort: facts?.sort ?? Number.MAX_SAFE_INTEGER,
      attributes: [],
    };
    entry.attributes.push(attribute);
    groups.set(key, entry);
  }
  return [...groups.values()]
    .sort((a, b) => a.sort - b.sort)
    .map((entry) => ({
      group: entry.group
        ? { slug: entry.group.slug, name: entry.group.name, description: entry.group.description }
        : null,
      attributes: entry.attributes,
    }));
}

/** What the storefront asks of the projections: the channel, its locale and the units shown. */
export type StorefrontOptions = {
  locale?: string | undefined;
  channelId?: string | undefined;
  unitSystem?: 'metric' | 'imperial' | undefined;
  units?: Record<string, string> | undefined;
  onlySelection?: boolean | undefined;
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
    /** `create`: the owner is new, so the defaults of attributes the entries leave out apply (BR-F06-37). */
    options?: { create?: boolean },
  ): Promise<Record<string, [unknown, unknown]>>;
  /** `missing_required` (§8.5) for each owner. */
  missingRequired(owners: readonly AttributeOwner[]): Promise<MissingAttribute[]>;
  /** The selection values of variants, by variant id. */
  selection(variantIds: readonly string[]): Promise<Map<string, VariantSelection>>;
  /**
   * F07.8: resolves the values of one matrix axis (F06 §8.1.1). `create: false` plans (a new value
   * has no key yet and nothing is written); `create: true` creates the new values in the caller's
   * transaction. F06 decides who may create values (`attributes:write`, or an attribute that
   * allows inline values with the permission it names).
   */
  resolveAxis(
    axis: { attribute: string; values: readonly AxisValueInput[] },
    context: OperationContext,
    options: { create: boolean },
  ): Promise<ResolvedAxis>;
  /**
   * F06 §9.1: what owners of one product type hold, as the admin outputs embed it, by raw owner
   * id. Owners that hold nothing are left out.
   */
  assigned(
    kind: AttributeOwner['kind'],
    typeId: string,
    ownerIds: readonly string[],
  ): Promise<Map<string, AssignedAttribute[]>>;
  /** F07.9: the values the owners hold (all attributes), for the change-type impact. */
  held(owners: readonly AttributeOwner[]): Promise<HeldValue[]>;
  /** F07.9: deletes the owner's values of `attributes` (raw uuids), owned values included. */
  remove(
    owner: AttributeOwner,
    attributes: readonly string[],
    context: OperationContext,
  ): Promise<void>;
  /** F07.9: duplicates the values of each `from` onto its `to` (owned values are copied, F06 §8.1). */
  copy(
    pairs: readonly { from: AttributeOwner; to: AttributeOwner }[],
    context: OperationContext,
  ): Promise<void>;
  /** F07.9: deletes every value of the owners (purge, BR-F07-50). */
  clear(owners: readonly AttributeOwner[], context: OperationContext): Promise<void>;
  /** Storefront projection of the selection attributes (F07.7); without it the product shows none. */
  storefrontSelection?(
    typeId: string,
    variantIds: readonly string[],
    options?: StorefrontOptions,
  ): Promise<StorefrontSelection>;
  /** Storefront-visible attribute values of a product or variant (F07.7); without it none are shown. */
  storefrontAttributes?(
    owner: AttributeOwner,
    options?: StorefrontOptions,
  ): Promise<StorefrontAttribute[]>;
}

/** A value of a matrix axis: an existing one by id, `slug:<slug>` or a decimal, or one to create. */
export type AxisValueInput = string | { new: string; swatch_hex?: string | undefined };

export type ResolvedAxisValue = {
  /** The stable key of the value in the selection signature; null while a new value is only planned. */
  key: string | null;
  /** The value slug (numeric: number and unit code), for SKU templates. */
  slug: string;
  /** `external_reference ?? slug`, for `{attr_code:…}`. */
  code: string;
  name: string;
  isNew: boolean;
  /** The entry that assigns the value to a variant (`AttributeAssignments.set`). */
  entry: AttributeEntry;
};

export type ResolvedAxis = {
  attribute: { id: string; slug: string; name: string };
  values: ResolvedAxisValue[];
};

/** One value an owner holds, with the key it has in the selection signature. */
export type HeldValue = {
  owner: AttributeOwner;
  /** Raw uuid of the attribute. */
  attribute: string;
  key: string | null;
  preview: string | null;
};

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

  assigned(): Promise<Map<string, AssignedAttribute[]>> {
    return Promise.resolve(new Map<string, AssignedAttribute[]>());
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
            sql`(coalesce(${table.value_required_override}, ${schema.attribute.value_required})
              ${owner.kind === 'variant' ? sql`or ${schema.productTypeVariantAttribute.is_variant_selection}` : sql``})`,
          ),
        )
        .orderBy(table.sort_order);
      for (const row of rows) {
        out.push({ owner, attribute: row.id, slug: row.slug, name: row.name });
      }
    }
    return out;
  }

  resolveAxis(): Promise<ResolvedAxis> {
    return Promise.reject(
      new ApiError({
        code: 'INVALID',
        field: 'axes',
        details: { reason: 'attribute_assignment_unavailable' },
      }),
    );
  }

  /** Nothing is stored, so there is nothing held, removed, copied or cleared. */
  held(): Promise<HeldValue[]> {
    return Promise.resolve([]);
  }
  remove(): Promise<void> {
    return Promise.resolve();
  }
  copy(): Promise<void> {
    return Promise.resolve();
  }
  clear(): Promise<void> {
    return Promise.resolve();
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

// ---------------------------------------------------------------------------------------------
// F23 bulk operations (not built): work that is too big for one request

/** What F07 hands to the bulk operation queue (F23 `bulk_operation.create`). */
export type BulkOperationJob = {
  kind: 'variant_generate' | 'product_duplicate' | 'product_bulk_update';
  /** The input of the operation as the caller sent it, plus what the job needs to resume. */
  payload: Record<string, unknown>;
  environmentId: string;
  actor: { type: string; id: string | null };
  requestId: string;
};

export interface BulkOperationQueue {
  /** Creates the job and returns its public id (`bop_…`). */
  enqueue(job: BulkOperationJob): Promise<string>;
}

/** Until F23 exists a request that needs the queue is refused, not silently shortened. */
export class UnavailableBulkOperations implements BulkOperationQueue {
  enqueue(): Promise<string> {
    return Promise.reject(
      new ApiError({ code: 'INVALID', details: { reason: 'bulk_operation_unavailable' } }),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Category tree (F08, not built): the lookups the admin list and the storefront filters need

/**
 * What the product lists need of the F08 category tree. F08 stores the tree and the additional
 * categories of a product; until it exists the default knows no descendants and no additional
 * categories.
 */
export interface CategoryTree {
  /** The categories in `ids` and all their descendants (raw uuids). */
  descendants(ids: readonly string[]): Promise<string[]>;
  /**
   * A SQL condition over `productId` (a product uuid column) that holds when the product sits in
   * one of `categoryIds` as an additional category; `null` when no such memberships are stored.
   */
  additionalMembership(productId: SQL, categoryIds: readonly string[]): SQL | null;
}

export class FlatCategoryTree implements CategoryTree {
  descendants(ids: readonly string[]): Promise<string[]> {
    return Promise.resolve([...ids]);
  }
  additionalMembership(): SQL | null {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Storefront catalog references (F08): the primary category and brand of a product card

/** A category or brand as the storefront product summary shows it, localized, with a public id. */
export type StorefrontCategoryRef = { id: string; name: string; slug: string; url_path: string };
export type StorefrontBrandRef = { id: string; name: string; slug: string };

/**
 * What the storefront product summary needs of F08: batch lookups by raw uuid, one query per page
 * of products. Categories or brands that are not visible on the storefront (a hidden category or
 * one in a hidden branch, a hidden brand) are left out of the result.
 */
export interface StorefrontCatalogRefs {
  categories(
    environmentId: string,
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, StorefrontCategoryRef>>;
  brands(
    environmentId: string,
    ids: readonly string[],
    locale: string,
  ): Promise<Map<string, StorefrontBrandRef>>;
}

/** Knows no categories or brands: every summary shows null. */
export class NoStorefrontCatalogRefs implements StorefrontCatalogRefs {
  categories(): Promise<Map<string, StorefrontCategoryRef>> {
    return Promise.resolve(new Map<string, never>());
  }
  brands(): Promise<Map<string, StorefrontBrandRef>> {
    return Promise.resolve(new Map<string, never>());
  }
}

// ---------------------------------------------------------------------------------------------
// Attribute filters (F06.6, not built)

/** One entry of the `attributes` filter (§9.2.1); `attribute` and the values are as the caller sent them. */
export type AttributeFilter = {
  attribute: string;
  values?: readonly string[] | undefined;
  range?: { gte?: string | undefined; lte?: string | undefined } | undefined;
  boolean?: boolean | undefined;
  date_range?: { gte?: string | undefined; lte?: string | undefined } | undefined;
  is_set?: boolean | undefined;
  /** `all` needs every value (multiselect, multi_reference); the default is any. */
  match?: 'any' | 'all' | undefined;
  /** Bounds already converted to the base unit (§8.12.1 rule 6); they compare `numeric_value_base`. */
  base_range?: { gte?: string | undefined; lte?: string | undefined } | undefined;
};

/**
 * The attribute-value queries of the lists. F06.6 owns the value tables, so it returns the SQL;
 * `ownerId` is the uuid column of the products or variants being listed. `null` means no values
 * are stored, so a filter on them matches nothing.
 */
export interface AttributeFilters {
  /** Owners whose values satisfy every filter. */
  matching(
    owner: 'product' | 'variant',
    ownerId: SQL,
    filters: readonly AttributeFilter[],
    options?: { channelId?: string },
  ): SQL | null;
  /** Products lacking a value for a required attribute; `null` uses `product.missing_required_count`. */
  missingRequired(ownerId: SQL): SQL | null;
}

export class NoAttributeFilters implements AttributeFilters {
  matching(): SQL | null {
    return null;
  }
  missingRequired(): SQL | null {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// F10 stock: initial stock of generated variants, stock rows of duplicated variants

export interface StockWriter {
  /** F10 `stock.set(variant, warehouse, quantity, reason)`; the caller checks `inventory:adjust`. */
  set(
    variantId: string,
    warehouse: string,
    quantity: number,
    reason: 'initial',
    context: OperationContext,
  ): Promise<void>;
  /**
   * §8.9 `stock: true`: a stock row with quantity 0 for each target variant in every warehouse
   * that stocks its source variant (raw variant uuids); the caller checks `inventory:adjust`.
   */
  copyRows(
    pairs: readonly { from: string; to: string }[],
    context: OperationContext,
  ): Promise<void>;
  /** BR-F07-50: removes the stock rows of purged variants; DEPENDENCY while units are promised. */
  purge(variantIds: readonly string[], context: OperationContext): Promise<void>;
}

export class UnavailableStock implements StockWriter {
  set(): Promise<void> {
    return Promise.reject(
      new ApiError({
        code: 'INVALID',
        field: 'defaults.stock',
        details: { reason: 'stock_unavailable' },
      }),
    );
  }
  copyRows(): Promise<void> {
    return Promise.reject(
      new ApiError({ code: 'INVALID', field: 'stock', details: { reason: 'stock_unavailable' } }),
    );
  }
  /** Without F10 there are no stock rows to remove. */
  purge(): Promise<void> {
    return Promise.resolve();
  }
}

// ---------------------------------------------------------------------------------------------
// F08 memberships of a product (F08 §9.6): additional categories, tags, manual collections

/** The `product.bulk_update` list fields F08 stores (§8.19). */
export type MembershipField = 'tag_ids' | 'additional_category_ids' | 'collection_ids';

/** The permission F08 asks for to change each membership. */
export const MEMBERSHIP_PERMISSIONS: Record<MembershipField, string> = {
  tag_ids: 'tags:write',
  additional_category_ids: 'categories:write',
  collection_ids: 'collections:write',
};

export interface CatalogMemberships {
  /** The memberships of a product (raw uuid) as public ids; collections: manual ones only. */
  of(productId: string, context: OperationContext): Promise<Record<MembershipField, string[]>>;
  /**
   * Adds or removes memberships of one product (raw uuid); `refs` are ids as the caller sent
   * them. Already present (add) or absent (remove) is not an error; a limit is.
   */
  change(
    op: 'add' | 'remove',
    field: MembershipField,
    productId: string,
    refs: readonly string[],
    context: OperationContext,
  ): Promise<void>;
}

export class UnavailableCatalogMemberships implements CatalogMemberships {
  of(): Promise<Record<MembershipField, string[]>> {
    return Promise.resolve({ tag_ids: [], additional_category_ids: [], collection_ids: [] });
  }
  change(_op: 'add' | 'remove', field: MembershipField): Promise<void> {
    return Promise.reject(
      new ApiError({ code: 'INVALID', details: { reason: 'memberships_unavailable', field } }),
    );
  }
}

// ---------------------------------------------------------------------------------------------
// Asset delivery URLs (F09.4) and stock (F10): what the storefront shows of them

/** A public asset as the storefront links to it. */
export type DeliveredAsset = {
  url: string;
  width: number | null;
  height: number | null;
  kind: string;
  alt: string | null;
  renditions: Record<string, string>;
};

/**
 * F09.4 builds delivery URLs (host, media path token, signing). It is not built, so the default
 * returns the URL path of the original (§8.5.1) without a host; private, trashed or not ready
 * assets are not returned.
 */
export interface AssetDelivery {
  /** By asset uuid. */
  deliver(assetIds: readonly string[]): Promise<Map<string, DeliveredAsset>>;
}

export class DatabaseAssetDelivery implements AssetDelivery {
  async deliver(assetIds: readonly string[]): Promise<Map<string, DeliveredAsset>> {
    const out = new Map<string, DeliveredAsset>();
    if (assetIds.length === 0) return out;
    const rows = await db
      .select({
        id: schema.asset.id,
        kind: schema.asset.kind,
        status: schema.asset.status,
        visibility: schema.asset.visibility,
        deleted_at: schema.asset.deleted_at,
        seo_filename: schema.asset.seo_filename,
        extension: schema.asset.extension,
        delivery_rev: schema.asset.delivery_rev,
        width: schema.asset.width,
        height: schema.asset.height,
        alt: schema.asset.alt,
      })
      .from(schema.asset)
      .where(inArray(schema.asset.id, [...assetIds]));
    const [settings] = await db
      .select({ token: schema.mediaSettings.media_path_token })
      .from(schema.mediaSettings)
      .limit(1);
    const token = settings?.token ?? 'media';
    for (const row of rows) {
      if (row.deleted_at !== null || row.status !== 'ready' || row.visibility !== 'public')
        continue;
      const id = encodePublicId('ast', row.id);
      const file = `${row.seo_filename}${row.extension ? `.${row.extension}` : ''}`;
      const base = `${token}/${row.kind === 'image' ? 'i' : 'o'}/${id}/r${String(row.delivery_rev)}`;
      out.set(row.id, {
        url: row.kind === 'image' ? `/${base}/-/${file}` : `/${base}/${file}`,
        width: row.width,
        height: row.height,
        kind: row.kind,
        alt: row.alt,
        renditions:
          row.kind === 'image'
            ? {
                thumb_300: `/${base}/w_300,f_auto/${file}`,
                thumb_600: `/${base}/w_600,f_auto/${file}`,
              }
            : {},
      });
    }
    return out;
  }
}

/**
 * F10 stock: the quantity a shopper may buy, per variant, capped by the channel setting. F10 is
 * not built, so the default knows none (`null` = not known or not limited).
 */
export interface StockAvailability {
  quantities(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, number | null>>;
  /** F10.5 §9.10: the full shopper-facing availability per variant; absent when F10 is not wired. */
  describe?(
    variantIds: readonly string[],
    channelId: string,
    country: string | undefined,
  ): Promise<Map<string, StorefrontStock>>;
}

export class NoStockAvailability implements StockAvailability {
  quantities(): Promise<Map<string, number | null>> {
    return Promise.resolve(new Map<string, number | null>());
  }
}

/**
 * F13 §8.12.3 read path guard: the live promotion price of variants whose cached promotion price
 * has passed a promotion start or end (`discounted_price` null: no promotion). Variants it does
 * not return keep their cached price. Absent until F13.4 is wired.
 */
export interface PromotionPriceGuard {
  live(
    environmentId: string,
    variantIds: readonly string[],
    channelId: string,
  ): Promise<Map<string, { discounted_price: string | null; promotion_id: string | null }>>;
}

export type ProductDependencies = {
  /** F23: more than 100 variants or products go here. */
  bulk: BulkOperationQueue;
  /** F10: stock of generated and duplicated variants. */
  stock: StockWriter;
  /** F08: additional categories, tags and manual collections (duplicate, bulk_update). */
  memberships: CatalogMemberships;
  assetUsages: AssetUsages;
  settings: CatalogSettingsReader;
  channels: ChannelAccess;
  assignments: AttributeAssignments;
  categories: CategoryTree;
  /** F08: the primary category and brand of a storefront product summary. */
  catalogRefs: StorefrontCatalogRefs;
  delivery: AssetDelivery;
  availability: StockAvailability;
  attributeFilters: AttributeFilters;
  checks: PublishChecks;
  /** F13.4: promotion prices at boundaries; optional. */
  promotionPrices?: PromotionPriceGuard;
  /** B1A.15: the storefront URL of a product in each locale of a channel (F05 templates); optional. */
  storefrontUrls?: StorefrontProductUrls;
  audit: AuditWriter;
  /** The clock, replaceable in tests. */
  now: () => Date;
};

/**
 * B1A.15: the channel's storefront URLs of a product, one per channel locale, from the F05 URL
 * templates (`seo.alternates`, hreflang). Null when the channel has no storefront base URL.
 */
export interface StorefrontProductUrls {
  forChannel(
    context: OperationContext,
    channelId: string,
  ): Promise<{
    locales: readonly string[];
    url(locale: string, product: { slug: string; id: string }): string | null;
  }>;
}
