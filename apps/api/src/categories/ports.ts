import { db, schema, sql } from '@commerce/db';
import { ApiError } from '@commerce/contracts';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';

// Ports of the category module (F08). Modules that are not merged yet (F21 redirects, F13/F11
// references, F23 bulk operations) come in through `CategoriesModule.forRoot`; stubs stand in.

/** The default locale and the active translation locales of the environment (F05.7). */
export interface CategoryLocales {
  /** The locale is an active, non-default locale of the environment. */
  isTranslatable(locale: string): Promise<boolean>;
}

export class DbCategoryLocales implements CategoryLocales {
  async isTranslatable(locale: string): Promise<boolean> {
    const rows = await db
      .select({ locale: schema.environmentLocale.locale })
      .from(schema.environmentLocale)
      .where(
        sql`${schema.environmentLocale.locale} = ${locale} and ${schema.environmentLocale.is_active} and not ${schema.environmentLocale.is_default}`,
      )
      .limit(1);
    return rows.length > 0;
  }
}

/** The storefront route of a category: `/c/<slug_path>` (AC-F08-04). */
export const CATEGORY_ROUTE_PREFIX = '/c/';

export type RedirectRequest = {
  from: string;
  to: string;
  /** The locale of a localized path; undefined for the default one. */
  locale?: string;
  reason: 'category_moved' | 'category_slug_changed' | 'category_deleted';
  /** Raw uuid of the category the redirect belongs to. */
  categoryId: string;
  /**
   * For a deleted category: the one `to` names (null: none, `to` is the home page) and whether the
   * merchant picked it. A picked one wins over `seo_settings.deleted_entity_behavior`.
   */
  heir?: { id: string | null; chosen: boolean };
};

/** F21 `url_redirect` service (BR-F08-12); until F21 is merged nothing is recorded. */
export interface RedirectService {
  create(redirects: readonly RedirectRequest[], context: OperationContext): Promise<void>;
}
export class NoRedirects implements RedirectService {
  create(): Promise<void> {
    return Promise.resolve();
  }
}

/** A reference to a category from another module (§8.5 `ReferenceRegistry`). */
export type CategoryReference = {
  module: string;
  entityType: string;
  /** Public id of the referencing entity. */
  id: string;
  name: string | null;
  status: string | null;
  /** An active or scheduled promotion or relation rule blocks the delete (BR-F08-11). */
  blocking: boolean;
};

/** F13 promotions, F11 relation rules and F21 menu items register what points at a category. */
export interface CategoryReferences {
  /** What references any of the categories (raw uuids). */
  find(categoryIds: readonly string[]): Promise<CategoryReference[]>;
  /** `force`: drops the blocking references of the module before the delete. */
  remove(categoryIds: readonly string[], context: OperationContext): Promise<void>;
}
export class NoCategoryReferences implements CategoryReferences {
  find(): Promise<CategoryReference[]> {
    return Promise.resolve([]);
  }
  remove(): Promise<void> {
    return Promise.resolve();
  }
}

export type ProductMembershipFacts = { id: string; name: string; primaryCategoryId: string | null };

/** What the tree operations need of the products that sit in categories (F07). */
export interface ProductCategoryLinks {
  /** The non-deleted products among `productIds` with their primary category (raw uuids). */
  find(productIds: readonly string[]): Promise<Map<string, ProductMembershipFacts>>;
  /**
   * Applies a membership change to a product through F07: `primary` writes
   * `product.primary_category_id`; `additional` is reported in `product.updated`
   * (`additional_category_ids`). Emits `product.updated` and the product audit entry.
   */
  applyChange(
    productId: string,
    change: {
      primary?: { from: string | null; to: string | null };
      additional?: { from: readonly string[]; to: readonly string[] };
    },
    context: OperationContext,
  ): Promise<void>;
  /** Non-deleted products whose primary category is one of `categoryIds`. */
  countPrimary(categoryIds: readonly string[]): Promise<number>;
  /**
   * Gives the products whose primary category is one of `categoryIds` the primary category
   * `targetId` (null clears it) and emits `product.updated` for each. Returns the product ids.
   */
  reassignPrimary(
    categoryIds: readonly string[],
    targetId: string | null,
    context: OperationContext,
  ): Promise<string[]>;
}

/** F23 bulk operation queue for deletes that are too big for one request (§8.5). */
export type CategoryBulkJob = {
  kind: 'category_delete';
  payload: Record<string, unknown>;
  environmentId: string;
  actor: { type: string; id: string | null };
  requestId: string;
};
export interface CategoryBulkQueue {
  enqueue(job: CategoryBulkJob): Promise<string>;
}
/** Until F23 exists a request that needs the queue is refused, not silently shortened. */
export class UnavailableCategoryBulk implements CategoryBulkQueue {
  enqueue(): Promise<string> {
    return Promise.reject(
      new ApiError({ code: 'INVALID', details: { reason: 'bulk_operation_unavailable' } }),
    );
  }
}

export type CategoryDependencies = {
  audit: AuditWriter;
  locales: CategoryLocales;
  redirects: RedirectService;
  references: CategoryReferences;
  products: ProductCategoryLinks;
  bulk: CategoryBulkQueue;
};
