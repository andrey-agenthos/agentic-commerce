import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ApiError,
  actualQueryCost,
  createRegistry,
  estimateQueryCost,
  queryCost,
} from '../src/index.js';

const registry = createRegistry();
const Item = z.object({ id: z.string() });
const input = z.object({
  first: z.coerce.number().int().optional(),
  search: z.string().optional(),
  expand: z
    .array(z.union([z.string(), z.object({ path: z.string(), first: z.number() })]))
    .optional(),
  items: z.array(z.unknown()).optional(),
});

const productList = registry.define({
  name: 'product.list',
  surface: 'admin',
  kind: 'list',
  title: 'List products',
  summary: 'Lists products.',
  input,
  output: z.object({ items: z.array(Item) }),
  permissions: ['products:read'],
  cost: {
    relations: {
      variants: {
        connection: true,
        relations: { media: { connection: true }, stock: { connection: true } },
      },
      media: { connection: true },
      reviews: { connection: true },
      category: {},
    },
  },
});
const productGet = registry.define({
  name: 'product.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get product',
  summary: 'Reads one product.',
  input: input.extend({ id: z.string() }),
  output: Item,
  permissions: ['products:read'],
});
const productCreate = registry.define({
  name: 'product.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create product',
  summary: 'Creates one.',
  input,
  output: Item,
  permissions: ['products:write'],
});
const variantBulk = registry.define({
  name: 'variant.bulk_update',
  surface: 'admin',
  kind: 'action',
  title: 'Bulk update',
  summary: 'Updates many.',
  input,
  output: Item,
  permissions: ['products:write'],
  bulk: true,
  cost: { callsSyncExtension: true },
});
const orderExport = registry.define({
  name: 'order.export',
  surface: 'admin',
  kind: 'action',
  title: 'Export orders',
  summary: 'Exports.',
  input,
  output: Item,
  permissions: ['orders:read'],
  cost: { base: 50 },
});
const shopList = registry.define({
  name: 'shop_product.list',
  surface: 'storefront',
  kind: 'list',
  title: 'List',
  summary: 'Lists.',
  input,
  output: z.object({ items: z.array(Item) }),
  permissions: [],
  cost: { relations: { variants: { connection: true } } },
});

describe('queryCost (8.5)', () => {
  it('charges 1 for a read, 10 for a mutation and 10 + 2 per item for a bulk one', () => {
    expect(queryCost(productGet, { id: 'p' })).toBe(1);
    expect(queryCost(productCreate, {})).toBe(10);
    expect(queryCost(variantBulk, { items: new Array(7).fill({}) })).toBe(10 + 14 + 5);
    expect(queryCost(orderExport, {})).toBe(50);
  });

  it('adds 1 per 10 items requested to a list, default 20', () => {
    expect(queryCost(productList, { first: 100 })).toBe(1 + 10);
    expect(queryCost(productList, { first: 11 })).toBe(1 + 2);
    expect(queryCost(productList, {})).toBe(1 + 2);
  });

  it('multiplies each expanded relation by the items of its parent', () => {
    // 1 + 10 for the list, then 100 parents x (1 + ceil(20 / 10)) for `variants`.
    expect(queryCost(productList, { first: 100, expand: ['variants'] })).toBe(11 + 100 * 3);
    // A to-one relation costs base + 1 per parent.
    expect(queryCost(productList, { first: 10, expand: ['category'] })).toBe(2 + 10 * 2);
    // A nested relation runs once per parent item x parent connection items (10 x 20).
    expect(queryCost(productList, { first: 10, expand: ['variants.media'] })).toBe(
      2 + 10 * 3 + 200 * 3,
    );
    // A shared prefix is charged once.
    expect(
      queryCost(productList, { first: 10, expand: ['variants.media', 'variants.stock'] }),
    ).toBe(2 + 30 + 600 + 600);
  });

  it('sizes a connection with { path, first } and ignores relations the operation does not declare', () => {
    expect(queryCost(productList, { first: 1, expand: [{ path: 'variants', first: 100 }] })).toBe(
      2 + 1 * (1 + 10),
    );
    expect(queryCost(productList, { first: 1, expand: ['nonsense'] })).toBe(2);
    expect(queryCost(productList, { first: 1, expand: 'variants,media' })).toBe(2 + 3 + 3);
    expect(queryCost(productList, { first: 1, expand: ['variants:100', 'media:5'] })).toBe(
      2 + 11 + 2,
    );
  });

  it('adds 5 for full-text search', () => {
    expect(queryCost(productList, { first: 10, search: 'linen' })).toBe(2 + 5);
  });

  it('rejects a selection deeper than the surface allows (QUERY_TOO_COMPLEX)', () => {
    const deep = registry.define({
      name: 'deep.list',
      surface: 'storefront',
      kind: 'list',
      title: 'Deep',
      summary: 'Deep.',
      input,
      output: z.object({ items: z.array(Item) }),
      permissions: [],
      cost: {
        relations: {
          a: {
            relations: {
              b: {
                relations: {
                  c: {
                    relations: {
                      d: { relations: { e: { relations: { f: { relations: { g: {} } } } } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(() => queryCost(deep, { first: 1, expand: ['a.b.c.d.e.f'] })).not.toThrow();
    expect(() => queryCost(deep, { first: 1, expand: ['a.b.c.d.e.f.g'] })).toThrow(
      expect.objectContaining({ items: [expect.objectContaining({ code: 'QUERY_TOO_COMPLEX' })] }),
    );
  });
});

describe('estimateQueryCost', () => {
  it('refuses a request above the surface maximum with the cost and the limit', () => {
    try {
      estimateQueryCost(productList, {
        first: 100,
        expand: ['variants', 'media', 'reviews'].map((path) => ({ path, first: 100 })),
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      const item = (error as ApiError).items[0];
      expect(item?.code).toBe('QUERY_COST_EXCEEDED');
      expect(item?.details).toEqual({ cost: 11 + 3 * 100 * 11, max: 1_000 });
      expect((error as ApiError).status).toBe(400);
    }
  });

  it('uses 500 on the Storefront and allows a request at the maximum', () => {
    expect(() =>
      estimateQueryCost(shopList, { first: 100, expand: [{ path: 'variants', first: 100 }] }),
    ).toThrow(
      expect.objectContaining({
        items: [expect.objectContaining({ details: { cost: 1_111, max: 500 } })],
      }),
    );
    expect(estimateQueryCost(productGet, { id: 'x' })).toBe(1);
  });
});

describe('actualQueryCost', () => {
  it('recomputes a list with the items it really returned, never below 1', () => {
    const request = { first: 100, expand: ['variants'] };
    expect(queryCost(productList, request)).toBe(11 + 300);
    expect(actualQueryCost(productList, request, { items: [{ id: 'a' }, { id: 'b' }] })).toBe(
      1 + 1 + 2 * 3,
    );
    expect(actualQueryCost(productList, request, { items: [] })).toBe(1);
    expect(actualQueryCost(productGet, { id: 'x' }, { id: 'x' })).toBe(1);
  });
});
