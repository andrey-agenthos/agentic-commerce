import type { schema } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { SchemaChangeEngine } from './schema-change.js';

/** What F09 `asset` tells F06 about an asset used as a swatch image (§5.13.3). */
export type SwatchAssetInfo = { kind: 'image' | 'other' | 'unverified'; ready: boolean };

/**
 * F09 supplies the lookup and `asset_usage` registration. Until it is merged the stub accepts
 * any well-formed id (`unverified`, ready) and records nothing.
 */
export interface AttributeAssets {
  lookup(assetId: string): Promise<SwatchAssetInfo | null>;
  /** Registers (or, with null, releases) `asset_usage(attribute_value, swatch_asset_id)`. */
  recordUsage(valueId: string, assetId: string | null): Promise<void>;
  /** The facts F06.2 checks for a `file` value or a rich text image (§5.13.10); null when the asset is not in the environment. */
  lookupFile(assetId: string): Promise<FileAssetInfo | null>;
  /** Registers (or, with null, releases) `asset_usage(attribute_value, file_asset_id)`. */
  recordFileUsage(valueId: string, assetId: string | null): Promise<void>;
  /** Imports a URL into a new asset (F09 upload session). Ready when it is small enough to finish at once. */
  importFromUrl(url: string, maxBytes: number): Promise<UrlImportResult>;
}

export type FileAssetInfo = {
  /** The asset's raw uuid. */
  id: string;
  status: 'ready' | 'processing' | 'failed';
  mimeType: string;
  bytes: number;
  filename: string;
  kind: 'document' | 'image' | 'video' | 'audio' | 'model_3d' | 'other';
  isPrivate: boolean;
};
export type UrlImportResult =
  { status: 'ready'; asset: FileAssetInfo } | { status: 'pending'; sessionId: string };

/**
 * Until F09 is merged nothing can be said about an asset, so file values are refused as not found
 * and swatch images are accepted unverified.
 */
export class UnverifiedAssets implements AttributeAssets {
  lookup(): Promise<SwatchAssetInfo | null> {
    return Promise.resolve({ kind: 'unverified', ready: true });
  }
  recordUsage(): Promise<void> {
    return Promise.resolve();
  }
  lookupFile(): Promise<FileAssetInfo | null> {
    return Promise.resolve(null);
  }
  recordFileUsage(): Promise<void> {
    return Promise.resolve();
  }
  importFromUrl(): Promise<UrlImportResult> {
    return Promise.resolve({ status: 'pending', sessionId: 'unavailable' });
  }
}
export const ATTRIBUTE_ASSETS = Symbol('ATTRIBUTE_ASSETS');

/** F05.7 `environment_locale`: translations are accepted for enabled locales only. */
export interface AttributeLocales {
  isEnabled(locale: string): Promise<boolean>;
}
/** Accepts any well-formed BCP-47 tag until F05.7 lands. */
export class AnyLocale implements AttributeLocales {
  isEnabled(locale: string): Promise<boolean> {
    return Promise.resolve(/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(locale));
  }
}
export const ATTRIBUTE_LOCALES = Symbol('ATTRIBUTE_LOCALES');

export type GroupInfo = {
  id: string;
  slug: string;
  name: string;
  appliesTo: schema.AttributeGroupAppliesTo;
};
/** The default group of an attribute (F06.4 `attribute_group`). */
export interface AttributeGroups {
  /** The groups among `ids` that exist, keyed by id. */
  lookup(ids: readonly string[]): Promise<Map<string, GroupInfo>>;
}
/** A stand-in with no groups, for tests of modules that do not need them. */
export class NoGroups implements AttributeGroups {
  lookup(): Promise<Map<string, GroupInfo>> {
    return Promise.resolve(new Map<string, GroupInfo>());
  }
}
export const ATTRIBUTE_GROUPS = Symbol('ATTRIBUTE_GROUPS');

export type ReferenceEntity = schema.EntityType;
/** What F06 caches and checks about a reference target (§5.13.11). Ids are raw uuids. */
export type ReferenceTarget = {
  id: string;
  entityType: ReferenceEntity;
  /** Product: its slug. Variant: product slug + "-" + SKU slug. */
  slug: string;
  /** Product name, "Product – Variant", category, collection, page title or brand name. */
  name: string;
  /** `product_type_id` (product, variant) or `page_type_id` (page); null for the others. */
  typeId: string | null;
  /** A variant's product. */
  productId: string | null;
};

/**
 * The owners of the target entities (F07 products and variants, F08 categories, collections and
 * brands, F21 pages) implement this and pass it to `AttributesModule.forRoot`. Until they are
 * merged nothing resolves, so no reference value can be saved.
 */
export interface ReferenceTargets {
  /** `prd_…`, `slug:red-tee` or `ext:ERP-1`; null when it is not in the environment or is soft-deleted. */
  resolve(entityType: ReferenceEntity, reference: string): Promise<ReferenceTarget | null>;
  /** The current facts of targets that still exist, by raw id. */
  describe(
    entityType: ReferenceEntity,
    ids: readonly string[],
  ): Promise<Map<string, ReferenceTarget>>;
  /** The ids a shopper may see in the channel (published products, collections and pages; BR-F06-39). */
  visibleIn(
    entityType: ReferenceEntity,
    ids: readonly string[],
    channel: string,
  ): Promise<Set<string>>;
  /** Which of the product type (product, variant) or page type (page) ids exist. */
  existingTypes(entityType: ReferenceEntity, typeIds: readonly string[]): Promise<Set<string>>;
}
export class NoReferenceTargets implements ReferenceTargets {
  resolve(): Promise<ReferenceTarget | null> {
    return Promise.resolve(null);
  }
  describe(): Promise<Map<string, ReferenceTarget>> {
    return Promise.resolve(new Map<string, ReferenceTarget>());
  }
  visibleIn(): Promise<Set<string>> {
    return Promise.resolve(new Set<string>());
  }
  /** Accepts the ids as given: product types arrive with F06.5, page types with F21. */
  existingTypes(_entityType: ReferenceEntity, typeIds: readonly string[]): Promise<Set<string>> {
    return Promise.resolve(new Set(typeIds));
  }
}

/** What validation needs to know about the store: the time zone relative dates are read in (F05 `store_settings`). */
export interface AttributeStoreContext {
  timezone(): Promise<string>;
  now(): Date;
}
/** UTC and the system clock until the settings module offers a read operation. */
export class UtcStoreContext implements AttributeStoreContext {
  timezone(): Promise<string> {
    return Promise.resolve('UTC');
  }
  now(): Date {
    return new Date();
  }
}
export const ATTRIBUTE_STORE_CONTEXT = Symbol('ATTRIBUTE_STORE_CONTEXT');

/** F12 `tax_class`: what a product type shows of its default tax class. Ids are raw uuids. */
export type TaxClassInfo = { id: string; name: string | null };
export interface TaxClasses {
  /** The tax classes among `ids` that exist, keyed by id. */
  lookup(ids: readonly string[]): Promise<Map<string, TaxClassInfo>>;
}
/** Until F12 is merged every well-formed id is accepted (like `UnverifiedAssets`) and has no name. */
export class UnverifiedTaxClasses implements TaxClasses {
  lookup(ids: readonly string[]): Promise<Map<string, TaxClassInfo>> {
    return Promise.resolve(new Map(ids.map((id) => [id, { id, name: null }] as const)));
  }
}

/**
 * What F06.5 needs to know of the products and variants of a type (F07). F06.6 and F06.7 build
 * the real implementation on the assignment tables; until F07 lands there are no owners.
 */
export interface ProductTypeOwners {
  /** Products per type, soft-deleted ones within the purge window included (BR-F06-27). */
  productCounts(typeIds: readonly string[]): Promise<Map<string, number>>;
  /** Products of the type with more than one non-deleted variant (BR-F06-25). */
  multiVariantProductCount(typeId: string): Promise<number>;
  /** Non-deleted variants of the type's products (BR-F06-23). */
  variantCount(typeId: string): Promise<number>;
  /** Owners that hold a value of the attribute at the level (BR-F06-29). */
  assignmentCount(
    typeId: string,
    attributeId: string,
    level: 'product' | 'variant',
  ): Promise<number>;
  /** Products whose variants would share a signature once the axis is gone (BR-F06-24). */
  selectionCollisions(typeId: string, attributeId: string): Promise<string[]>;
  /** Gives every existing variant `value` for a new axis and recomputes the signatures (BR-F06-23). */
  applySelectionDefault(typeId: string, attributeId: string, value: unknown): Promise<void>;
  /** Deletes the owners' values of the attributes, owned value rows included (BR-F06-29). */
  deleteAssignments(
    typeId: string,
    attributeIds: readonly string[],
    level: 'product' | 'variant',
  ): Promise<void>;
  /** Recomputes `selection_signature` of every variant of the type after its axes changed. */
  recomputeSignatures(typeId: string): Promise<void>;
}
/** No products exist before F07. */
export class NoProductOwners implements ProductTypeOwners {
  productCounts(typeIds: readonly string[]): Promise<Map<string, number>> {
    return Promise.resolve(new Map(typeIds.map((id) => [id, 0] as const)));
  }
  multiVariantProductCount(): Promise<number> {
    return Promise.resolve(0);
  }
  variantCount(): Promise<number> {
    return Promise.resolve(0);
  }
  assignmentCount(): Promise<number> {
    return Promise.resolve(0);
  }
  selectionCollisions(): Promise<string[]> {
    return Promise.resolve([]);
  }
  applySelectionDefault(): Promise<void> {
    return Promise.resolve();
  }
  deleteAssignments(): Promise<void> {
    return Promise.resolve();
  }
  recomputeSignatures(): Promise<void> {
    return Promise.resolve();
  }
}

export type AttributeDependencies = {
  assets: AttributeAssets;
  locales: AttributeLocales;
  groups: AttributeGroups;
  store: AttributeStoreContext;
  targets: ReferenceTargets;
  taxClasses: TaxClasses;
  owners: ProductTypeOwners;
  /** F06.7: previews, locks and the F23 hand-off of schema changes. */
  schemaChange: SchemaChangeEngine;
  audit: AuditWriter;
};
