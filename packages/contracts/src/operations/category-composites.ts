// F08 §9.5 MCP composites (slice F08.13): the operations behind `category_tree_import`,
// `category_suggest_for_products` and `catalog_find_uncategorized`. MCP tools are generated from
// the registry, so each is one operation; handlers: apps/api/src/categories/composites.handlers.ts.
import { z } from 'zod';
import { registry } from './registry.js';

export const MAX_TREE_IMPORT_NODES = 500;
export const MAX_SUGGEST_PRODUCTS = 50;
export const MAX_UNCATEGORIZED_LIMIT = 200;

export type CategoryTreeImportNode = {
  name: string;
  slug?: string | undefined;
  is_visible?: boolean | undefined;
  children?: CategoryTreeImportNode[] | undefined;
};

export const CategoryTreeImportNodeSchema: z.ZodType<CategoryTreeImportNode> = z.lazy(() =>
  z.object({
    name: z.string().min(1).max(250),
    slug: z.string().min(1).max(255).optional(),
    is_visible: z.boolean().optional(),
    children: z.array(CategoryTreeImportNodeSchema).optional(),
  }),
);

export const categoryTreeImport = registry.define({
  name: 'category.tree_import',
  surface: 'admin',
  kind: 'action',
  title: 'Import a category tree',
  summary:
    'Creates a nested tree of up to 500 categories in one call, below `parent_id` or at the root. A node whose slug already exists under the same parent is reused, not duplicated, and its children are imported below it. Returns the id of every node by slug path.',
  input: z.object({
    parent_id: z.string().min(1).max(300).nullable().optional(),
    nodes: z.array(CategoryTreeImportNodeSchema).min(1).max(MAX_TREE_IMPORT_NODES),
  }),
  output: z.object({
    created: z.number().int(),
    existing: z.number().int(),
    ids: z.array(z.object({ path: z.string(), id: z.string(), created: z.boolean() })),
  }),
  permissions: ['categories:write'],
  http: { method: 'POST', path: '/category/tree_import', success: 200 },
});

export const categorySuggestForProducts = registry.define({
  name: 'category.suggest_for_products',
  surface: 'admin',
  kind: 'read_action',
  title: 'Suggest categories for products',
  summary:
    'Ranks categories for each of up to 50 products by how many words of the category name and path appear in the product name. Never writes. Similarity by embeddings arrives with F22.',
  input: z.object({
    product_ids: z.array(z.string().min(1).max(300)).min(1).max(MAX_SUGGEST_PRODUCTS),
    limit: z.number().int().min(1).max(10).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        product_id: z.string(),
        suggestions: z.array(
          z.object({
            category_id: z.string(),
            slug_path: z.string(),
            score: z.number(),
          }),
        ),
      }),
    ),
  }),
  permissions: ['categories:read', 'products:read'],
  http: { method: 'POST', path: '/category/suggest_for_products', success: 200 },
});

export const catalogFindUncategorized = registry.define({
  name: 'catalog.find_uncategorized',
  surface: 'admin',
  kind: 'read_action',
  title: 'Find products without a category',
  summary:
    'Lists the products that have no primary category, newest first, at most 200 per call. `after` is the `next` value of the previous call.',
  input: z.object({
    limit: z.number().int().min(1).max(MAX_UNCATEGORIZED_LIMIT).optional(),
    after: z.string().max(100).optional(),
  }),
  output: z.object({
    items: z.array(z.object({ id: z.string(), name: z.string(), status: z.string() })),
    next: z.string().nullable(),
  }),
  permissions: ['products:read'],
  http: { method: 'POST', path: '/catalog/find_uncategorized', success: 200 },
});
