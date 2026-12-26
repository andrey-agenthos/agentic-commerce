import {
  ApiError,
  COLLECTION_SORT_VALUES,
  CATEGORY_LISTING_STRATEGIES,
  mediaAssets,
  storefrontBrandGet,
  storefrontCategoryGet,
  storefrontCategoryProducts,
  storefrontCollectionGet,
  storefrontCollectionProducts,
  storefrontPageGet,
  storefrontProductList,
  type Operation,
  type PublicAsset,
  type StorefrontBrand,
  type StorefrontCategory,
  type StorefrontCollection,
  type StorefrontPage,
  type StorefrontProductSummary,
} from '@commerce/contracts';
import type { z } from 'zod';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';

// F27.6: what the Storefront layout read needs from the owners of referenced things (03 C-24 b):
// visibility in the request channel, public summaries for `expand`, and the products of a
// `product_list` source. The default goes through the owners' own Storefront operations, so the
// owners' visibility rules apply unchanged and no F07/F08/F09 table is read here.

/** The request a read belongs to: its context (publishable key), channel (`chn_…`) and locale. */
export type StorefrontReadScope = {
  context: OperationContext;
  channel: string;
  locale: string;
};

export type EntityRef = { id: string } | { slug: string };

export interface LayoutStorefrontReads {
  /** Products visible in the channel by public id; the others are absent. `inStock` keeps only those in stock. */
  products(
    scope: StorefrontReadScope,
    ids: readonly string[],
    options?: { inStock?: boolean },
  ): Promise<Map<string, StorefrontProductSummary>>;
  /** A product visible in the channel, by id or slug. */
  product(scope: StorefrontReadScope, ref: EntityRef): Promise<StorefrontProductSummary | null>;
  /** The first products of a live collection, in its order or `sort`. */
  collectionProducts(
    scope: StorefrontReadScope,
    collectionId: string,
    first: number,
    sort?: string,
  ): Promise<StorefrontProductSummary[]>;
  /** The first products of a visible category and its descendants, in its order or `sort`. */
  categoryProducts(
    scope: StorefrontReadScope,
    categoryId: string,
    first: number,
    sort?: string,
  ): Promise<StorefrontProductSummary[]>;
  category(scope: StorefrontReadScope, ref: EntityRef): Promise<StorefrontCategory | null>;
  collection(scope: StorefrontReadScope, ref: EntityRef): Promise<StorefrontCollection | null>;
  brand(scope: StorefrontReadScope, ref: EntityRef): Promise<StorefrontBrand | null>;
  /** A page published in the channel, by id or slug. */
  page(scope: StorefrontReadScope, ref: EntityRef): Promise<StorefrontPage | null>;
  /** Public, deliverable assets by public id (`ast_…`). */
  assets(scope: StorefrontReadScope, ids: readonly string[]): Promise<Map<string, PublicAsset>>;
}

const BATCH = 100;

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const isNotFound = (error: unknown) =>
  error instanceof ApiError && error.items.some((item) => item.code === 'NOT_FOUND');

const COLLECTION_SORTS: readonly string[] = COLLECTION_SORT_VALUES.filter((s) => s !== 'manual');
const CATEGORY_SORTS: readonly string[] = CATEGORY_LISTING_STRATEGIES;

/** Calls the owners' Storefront operations with the caller's context, their headers muted. */
export class OperationStorefrontReads implements LayoutStorefrontReads {
  constructor(private readonly handlers: OperationHandlers) {}

  private async invoke<O extends Operation>(
    operation: O,
    input: z.input<O['input']>,
    scope: StorefrontReadScope,
  ): Promise<z.output<O['output']> | null> {
    const handler = this.handlers.get(operation.name);
    if (!handler) throw new Error(`${operation.name} has no handler`);
    const context: OperationContext = {
      ...scope.context,
      operation: operation.name,
      // The layout response sets its own cache headers; the inner reads' are not wanted.
      response: { append: () => undefined },
    };
    try {
      const value = await handler(parseInput(operation.input, input), context);
      return operation.output.parse(value) as z.output<O['output']>;
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async products(
    scope: StorefrontReadScope,
    ids: readonly string[],
    options: { inStock?: boolean } = {},
  ): Promise<Map<string, StorefrontProductSummary>> {
    const out = new Map<string, StorefrontProductSummary>();
    for (const part of chunks([...new Set(ids)], BATCH)) {
      const page = await this.invoke(
        storefrontProductList,
        {
          channel: scope.channel,
          locale: scope.locale,
          first: part.length,
          filter: { ids: part, ...(options.inStock ? { in_stock: true } : {}) },
        },
        scope,
      );
      for (const item of page?.items ?? []) out.set(item.id, item);
    }
    return out;
  }

  async product(scope: StorefrontReadScope, ref: EntityRef) {
    const page = await this.invoke(
      storefrontProductList,
      {
        channel: scope.channel,
        locale: scope.locale,
        first: 1,
        filter: 'id' in ref ? { ids: [ref.id] } : { slugs: [ref.slug] },
      },
      scope,
    );
    return page?.items[0] ?? null;
  }

  async collectionProducts(
    scope: StorefrontReadScope,
    collectionId: string,
    first: number,
    sort?: string,
  ) {
    const page = await this.invoke(
      storefrontCollectionProducts,
      {
        collection: collectionId,
        channel: scope.channel,
        locale: scope.locale,
        first,
        ...(sort !== undefined && COLLECTION_SORTS.includes(sort)
          ? { sort: sort as 'default' }
          : {}),
      },
      scope,
    );
    return page?.items ?? [];
  }

  async categoryProducts(
    scope: StorefrontReadScope,
    categoryId: string,
    first: number,
    sort?: string,
  ) {
    const page = await this.invoke(
      storefrontCategoryProducts,
      {
        category: categoryId,
        channel: scope.channel,
        locale: scope.locale,
        first,
        ...(sort !== undefined && CATEGORY_SORTS.includes(sort) ? { sort: sort as 'default' } : {}),
      },
      scope,
    );
    return page?.items ?? [];
  }

  category(scope: StorefrontReadScope, ref: EntityRef) {
    return this.invoke(storefrontCategoryGet, { ...ref, locale: scope.locale }, scope);
  }

  collection(scope: StorefrontReadScope, ref: EntityRef) {
    return this.invoke(
      storefrontCollectionGet,
      { ...ref, channel: scope.channel, locale: scope.locale },
      scope,
    );
  }

  brand(scope: StorefrontReadScope, ref: EntityRef) {
    return this.invoke(
      storefrontBrandGet,
      { ...ref, channel: scope.channel, locale: scope.locale },
      scope,
    );
  }

  page(scope: StorefrontReadScope, ref: EntityRef) {
    return this.invoke(
      storefrontPageGet,
      { ...ref, channel: scope.channel, locale: scope.locale },
      scope,
    );
  }

  async assets(scope: StorefrontReadScope, ids: readonly string[]) {
    const out = new Map<string, PublicAsset>();
    for (const part of chunks([...new Set(ids)], BATCH)) {
      const found = await this.invoke(mediaAssets, { ids: part, locale: scope.locale }, scope);
      for (const item of found?.items ?? []) out.set(item.id, item);
    }
    return out;
  }
}
