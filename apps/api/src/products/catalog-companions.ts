import { ApiError, categoryError, encodePublicId } from '@commerce/contracts';
import { additionalCategoriesOf } from '../categories/membership.js';
import { purgeStock } from '../inventory/purge.js';
import { tagsOfProduct } from '../brands/tag.handlers.js';
import type { OperationContext, OperationHandlers } from '../gateway/handlers.js';
import type { CatalogMemberships, MembershipField, StockWriter } from './ports.js';
import { environmentOf } from './support.js';

/**
 * F07.9 against the modules that own the data: F08 memberships (additional categories, tags,
 * manual collections) and F10 stock rows. Writes go through the owners' operations, so their
 * rules, counters, events and audit entries apply; F07 never touches their tables. The caller
 * checks the permissions (the gateway is not in between).
 */

type Handler = (input: unknown, context: OperationContext) => Promise<unknown>;

function handlerOf(handlers: OperationHandlers, name: string): Handler {
  const handler = handlers.get(name);
  if (!handler) throw new ApiError({ code: 'INTERNAL', details: { missing_operation: name } });
  return handler as unknown as Handler;
}

type Skipped = { product_id: string; reason: string };

export class OperationCatalogMemberships implements CatalogMemberships {
  constructor(private readonly handlers: OperationHandlers) {}

  async of(productId: string, context: OperationContext) {
    const environment = environmentOf(context);
    const collections = (await handlerOf(this.handlers, 'collection.list')(
      {
        first: 100,
        include_total: false,
        product_id: encodePublicId('prd', productId),
        filter: { kind: { eq: 'manual' } },
      },
      context,
    )) as { items: { id: string; kind: string }[] };
    return {
      additional_category_ids: (await additionalCategoriesOf(environment.id, productId)).map((id) =>
        encodePublicId('cat', id),
      ),
      tag_ids: (await tagsOfProduct(environment.id, productId)).map((id) =>
        encodePublicId('tag', id),
      ),
      collection_ids: collections.items
        .filter((item) => item.kind === 'manual')
        .map((item) => item.id),
    };
  }

  async change(
    op: 'add' | 'remove',
    field: MembershipField,
    productId: string,
    refs: readonly string[],
    context: OperationContext,
  ): Promise<void> {
    const product = encodePublicId('prd', productId);
    const call = (name: string, input: unknown) => handlerOf(this.handlers, name)(input, context);
    if (field === 'tag_ids') {
      const result = (await call(op === 'add' ? 'tag.bulk_assign' : 'tag.bulk_unassign', {
        tag_ids: [...refs],
        product_ids: [product],
      })) as { errors?: { code: string }[] };
      const error = result.errors?.[0];
      if (error?.code === 'TOO_MANY_TAGS') throw categoryError('TOO_MANY_TAGS', 'value');
      if (error) throw new ApiError({ code: 'NOT_FOUND', field: 'value' });
      return;
    }
    for (const ref of refs) {
      if (field === 'additional_category_ids') {
        const result = (await call(
          op === 'add' ? 'category.assign_products' : 'category.unassign_products',
          { id: ref, product_ids: [product], mode: 'additional' },
        )) as { skipped: Skipped[] };
        // BR-F07-46: the primary category and a category already held are left out silently.
        if (result.skipped.some((item) => item.reason === 'TOO_MANY_CATEGORIES')) {
          throw categoryError('TOO_MANY_CATEGORIES', 'value');
        }
      } else {
        await call(op === 'add' ? 'collection.add_products' : 'collection.remove_products', {
          id: ref,
          product_ids: [product],
        });
      }
    }
  }
}

type StockRow = { warehouse: { id: string } };

export class OperationStock implements StockWriter {
  constructor(private readonly handlers: OperationHandlers) {}

  async set(
    variantId: string,
    warehouse: string,
    quantity: number,
    _reason: 'initial',
    context: OperationContext,
  ): Promise<void> {
    // `stock.create` books the quantity as an `initial_stock` movement.
    await handlerOf(this.handlers, 'stock.create')(
      {
        variant_id: encodePublicId('var', variantId),
        warehouse_id: warehouse,
        quantity_on_hand: quantity,
      },
      context,
    );
  }

  async copyRows(
    pairs: readonly { from: string; to: string }[],
    context: OperationContext,
  ): Promise<void> {
    const list = handlerOf(this.handlers, 'stock.list');
    const create = handlerOf(this.handlers, 'stock.create');
    for (const pair of pairs) {
      let after: string | undefined;
      do {
        const page = (await list(
          {
            first: 100,
            include_total: false,
            filter: { variant_id: { eq: encodePublicId('var', pair.from) } },
            ...(after ? { after } : {}),
          },
          context,
        )) as {
          items: StockRow[];
          page_info: { has_next_page: boolean; end_cursor: string | null };
        };
        for (const row of page.items) {
          await create(
            {
              variant_id: encodePublicId('var', pair.to),
              warehouse_id: row.warehouse.id,
              quantity_on_hand: 0,
            },
            context,
          );
        }
        after = page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined;
      } while (after);
    }
  }

  purge(variantIds: readonly string[], context: OperationContext): Promise<void> {
    return purgeStock(context, variantIds);
  }
}
