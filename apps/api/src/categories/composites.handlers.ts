import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type CategoryTreeImportNode,
  type catalogFindUncategorized,
  type categorySuggestForProducts,
  type categoryTreeImport,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { CategoryHandlers } from './category.handlers.js';

// F08 §9.5 MCP composites (slice F08.13). Embedding similarity (F22) is not built: suggestions
// score the words the product name shares with the category name and slug path.

const cat = (id: string) => encodePublicId('cat', id);
const prd = (id: string) => encodePublicId('prd', id);

const words = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2),
  );

export function compositeHandlers(categories: Pick<CategoryHandlers, 'create'>) {
  const countNodes = (nodes: readonly CategoryTreeImportNode[]): number =>
    nodes.reduce((sum, node) => sum + 1 + countNodes(node.children ?? []), 0);

  async function importLevel(
    nodes: readonly CategoryTreeImportNode[],
    parent: { id: string; slugPath: string } | null,
    context: OperationContext,
    out: { path: string; id: string; created: boolean }[],
  ): Promise<void> {
    const environment = environmentOf(context);
    for (const node of nodes) {
      const wantedSlug = node.slug ?? null;
      const found =
        wantedSlug === null
          ? { rows: [] }
          : await db.execute<{ id: string; slug_path: string }>(
              sql`select id, slug_path from category
                  where environment_id = ${environment.id}
                    and parent_id is not distinct from ${parent?.id ?? null}
                    and slug = ${wantedSlug}`,
            );
      const existing = found.rows[0];
      let publicId: string;
      let slugPath: string;
      let created: boolean;
      if (existing) {
        publicId = cat(existing.id);
        slugPath = existing.slug_path;
        created = false;
      } else {
        const made = await categories.create(
          {
            name: node.name,
            ...(node.slug === undefined ? {} : { slug: node.slug }),
            ...(node.is_visible === undefined ? {} : { is_visible: node.is_visible }),
            ...(parent ? { parent_id: cat(parent.id) } : {}),
          },
          context,
        );
        publicId = made.id;
        slugPath = made.slug_path;
        created = true;
      }
      out.push({ path: slugPath, id: publicId, created });
      const raw = decodePublicId('cat', publicId);
      if (raw === undefined) throw new ApiError({ code: 'INTERNAL' });
      await importLevel(node.children ?? [], { id: raw, slugPath }, context, out);
    }
  }

  return {
    treeImport: (async (input, context) => {
      if (countNodes(input.nodes) > 500) {
        throw new ApiError({ code: 'INVALID', field: 'nodes', details: { limit: 500 } });
      }
      let parent: { id: string; slugPath: string } | null = null;
      if (input.parent_id) {
        const raw = decodePublicId('cat', input.parent_id);
        const row =
          raw === undefined
            ? undefined
            : (
                await db.execute<{ id: string; slug_path: string }>(
                  sql`select id, slug_path from category
                      where environment_id = ${environmentOf(context).id} and id = ${raw}`,
                )
              ).rows[0];
        if (!row) throw new ApiError({ code: 'NOT_FOUND', field: 'parent_id' });
        parent = { id: row.id, slugPath: row.slug_path };
      }
      const ids: { path: string; id: string; created: boolean }[] = [];
      await importLevel(input.nodes, parent, context, ids);
      const created = ids.filter((item) => item.created).length;
      return { created, existing: ids.length - created, ids };
    }) satisfies OperationHandler<typeof categoryTreeImport>,

    suggest: (async (input, context) => {
      const environment = environmentOf(context);
      const limit = input.limit ?? 3;
      const raws: { ref: string; id: string }[] = [];
      for (const ref of input.product_ids) {
        const id = decodePublicId('prd', ref);
        if (id !== undefined) raws.push({ ref, id });
      }
      const products =
        raws.length === 0
          ? []
          : (
              await db.execute<{ id: string; name: string }>(
                sql`select id, name from product
                    where environment_id = ${environment.id} and deleted_at is null
                      and id in (${sql.join(
                        raws.map((r) => sql`${r.id}`),
                        sql`, `,
                      )})`,
              )
            ).rows;
      const tree = (
        await db.execute<{ id: string; name: string; slug_path: string }>(
          sql`select id, name, slug_path from category where environment_id = ${environment.id}`,
        )
      ).rows.map((row) => ({
        id: row.id,
        slugPath: row.slug_path,
        words: new Set([...words(row.name), ...words(row.slug_path.replace(/[-/]/g, ' '))]),
      }));
      const byId = new Map(products.map((p) => [p.id, p]));
      return {
        items: raws.flatMap(({ ref, id }) => {
          const product = byId.get(id);
          if (!product) return [];
          const have = words(product.name);
          const suggestions = tree
            .map((node) => {
              let shared = 0;
              for (const word of node.words) if (have.has(word)) shared += 1;
              return { node, score: node.words.size === 0 ? 0 : shared / node.words.size };
            })
            .filter((entry) => entry.score > 0)
            .sort((a, b) => b.score - a.score || a.node.slugPath.localeCompare(b.node.slugPath))
            .slice(0, limit)
            .map((entry) => ({
              category_id: cat(entry.node.id),
              slug_path: entry.node.slugPath,
              score: Math.round(entry.score * 100) / 100,
            }));
          return [{ product_id: ref, suggestions }];
        }),
      };
    }) satisfies OperationHandler<typeof categorySuggestForProducts>,

    findUncategorized: (async (input, context) => {
      const environment = environmentOf(context);
      const limit = input.limit ?? 50;
      const offset = input.after === undefined ? 0 : Number.parseInt(input.after, 10);
      if (!Number.isInteger(offset) || offset < 0) {
        throw new ApiError({ code: 'INVALID', field: 'after' });
      }
      const rows = (
        await db.execute<{ id: string; name: string; status: string }>(
          sql`select id, name, status from product
              where environment_id = ${environment.id} and deleted_at is null
                and primary_category_id is null
              order by created_at desc, id desc
              limit ${limit + 1} offset ${offset}`,
        )
      ).rows;
      const page = rows.slice(0, limit);
      return {
        items: page.map((row) => ({ id: prd(row.id), name: row.name, status: row.status })),
        next: rows.length > limit ? String(offset + limit) : null,
      };
    }) satisfies OperationHandler<typeof catalogFindUncategorized>,
  };
}
