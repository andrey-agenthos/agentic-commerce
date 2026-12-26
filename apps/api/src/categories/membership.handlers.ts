import {
  decodePublicId,
  encodePublicId,
  MAX_ADDITIONAL_CATEGORIES,
  type categoryAssignProducts,
  type categoryProducts,
  type categoryUnassignProducts,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { environmentOf, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { resolveChannel } from '../products/list-sql.js';
import { strategyOrder, type ListingStrategy } from './listing.js';
import {
  additionalCategoriesOf,
  recountCategoryCaches,
  writeAdditionalCategories,
} from './membership.js';
import { cleanupPins, withAncestors } from './pins.js';
import type { CategoryDependencies } from './ports.js';
import { findCategory, lockTree } from './tree.js';

// F08 §8.6, §9.2, §9.6 product membership of categories (slice F08.3).

const prd = (id: string) => encodePublicId('prd', id);
const cat = (id: string) => encodePublicId('cat', id);

type Skipped = { product_id: string; reason: string };

type ProductRow = {
  id: string;
  name: string;
  slug: string;
  status: 'draft' | 'active' | 'archived';
  primary_category_id: string | null;
  is_primary: boolean;
  is_additional: boolean;
  via_category_id: string;
  pinned_position: number | null;
  visible: boolean | null;
};

/** The categories a request means: the node, or the node and every descendant (§8.6). */
export function categorySet(environmentId: string, path: string, includeDescendants: boolean) {
  return includeDescendants
    ? sql`(select id from category where environment_id = ${environmentId} and path like ${`${path}%`})`
    : sql`(select id from category where environment_id = ${environmentId} and path = ${path})`;
}

export function membershipHandlers(deps: CategoryDependencies) {
  /** Public product ids to raw uuids; an id that is not one is skipped as `not_found`. */
  async function loadProducts(refs: readonly string[]) {
    const skipped: Skipped[] = [];
    const wanted = new Map<string, string>();
    for (const ref of refs) {
      const id = decodePublicId('prd', ref);
      if (id === undefined) skipped.push({ product_id: ref, reason: 'not_found' });
      else if (!wanted.has(id)) wanted.set(id, ref);
    }
    const found = await deps.products.find([...wanted.keys()]);
    for (const [id, ref] of wanted) {
      if (!found.has(id)) skipped.push({ product_id: ref, reason: 'not_found' });
    }
    return { skipped, found };
  }

  async function assign(
    input: Parameters<OperationHandler<typeof categoryAssignProducts>>[0],
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const category = await findCategory(environment.id, input.id, { field: 'id' });
    const { skipped, found } = await loadProducts(input.product_ids);
    const updated: string[] = [];
    const touched = new Set<string>([category.id]);
    for (const [productId, facts] of found) {
      const additional = await additionalCategoriesOf(environment.id, productId);
      if (input.mode === 'primary') {
        if (facts.primaryCategoryId === category.id) {
          skipped.push({ product_id: prd(productId), reason: 'already_primary' });
          continue;
        }
        // BR-F08-07: a category that becomes primary leaves the additional ones.
        const next = additional.filter((id) => id !== category.id);
        await deps.products.applyChange(
          productId,
          {
            primary: { from: facts.primaryCategoryId, to: category.id },
            ...(next.length === additional.length
              ? {}
              : { additional: { from: additional, to: next } }),
          },
          context,
        );
        if (next.length !== additional.length) {
          await writeAdditionalCategories(environment.id, productId, next, context.principal.actor);
        }
        if (facts.primaryCategoryId) touched.add(facts.primaryCategoryId);
      } else {
        if (facts.primaryCategoryId === category.id) {
          skipped.push({ product_id: prd(productId), reason: 'is_primary' });
          continue;
        }
        if (additional.includes(category.id)) {
          skipped.push({ product_id: prd(productId), reason: 'already_member' });
          continue;
        }
        if (additional.length >= MAX_ADDITIONAL_CATEGORIES) {
          skipped.push({ product_id: prd(productId), reason: 'TOO_MANY_CATEGORIES' });
          continue;
        }
        const next = [...additional, category.id];
        await writeAdditionalCategories(environment.id, productId, next, context.principal.actor);
        await deps.products.applyChange(
          productId,
          { additional: { from: additional, to: next } },
          context,
        );
      }
      updated.push(prd(productId));
    }
    await cleanupPins(environment.id, await withAncestors(environment.id, [...touched]), context);
    await recountCategoryCaches(environment.id, [...touched]);
    await writeAudit(deps.audit, context, {
      operation: 'category.assign_products',
      action: 'update',
      resource: { type: 'category', id: category.id, display: category.name },
      context: { mode: input.mode, updated_count: updated.length, skipped_count: skipped.length },
    });
    return { updated, skipped };
  }

  async function unassign(
    input: Parameters<OperationHandler<typeof categoryUnassignProducts>>[0],
    context: OperationContext,
  ) {
    const environment = environmentOf(context);
    await lockTree(environment.id);
    const category = await findCategory(environment.id, input.id, { field: 'id' });
    const { skipped, found } = await loadProducts(input.product_ids);
    const updated: string[] = [];
    for (const [productId, facts] of found) {
      if (input.mode === 'primary_clear') {
        if (facts.primaryCategoryId !== category.id) {
          skipped.push({ product_id: prd(productId), reason: 'not_primary' });
          continue;
        }
        await deps.products.applyChange(
          productId,
          { primary: { from: category.id, to: null } },
          context,
        );
      } else {
        const additional = await additionalCategoriesOf(environment.id, productId);
        if (!additional.includes(category.id)) {
          skipped.push({ product_id: prd(productId), reason: 'not_member' });
          continue;
        }
        const next = additional.filter((id) => id !== category.id);
        await writeAdditionalCategories(environment.id, productId, next, context.principal.actor);
        await deps.products.applyChange(
          productId,
          { additional: { from: additional, to: next } },
          context,
        );
      }
      updated.push(prd(productId));
    }
    await cleanupPins(environment.id, await withAncestors(environment.id, [category.id]), context);
    await recountCategoryCaches(environment.id, [category.id]);
    await writeAudit(deps.audit, context, {
      operation: 'category.unassign_products',
      action: 'update',
      resource: { type: 'category', id: category.id, display: category.name },
      context: { mode: input.mode, updated_count: updated.length, skipped_count: skipped.length },
    });
    return { updated, skipped };
  }

  return {
    assign: assign satisfies OperationHandler<typeof categoryAssignProducts>,
    unassign: unassign satisfies OperationHandler<typeof categoryUnassignProducts>,

    products: (async (input, context) => {
      const environment = environmentOf(context);
      const category = await findCategory(environment.id, input.id, { field: 'id' });
      const channel = input.channel
        ? await resolveChannel(environment.id, input.channel, 'channel')
        : undefined;
      const strategy = input.strategy ?? 'default';
      const first = input.first;
      const cursorQuery = {
        op: 'category.products',
        filter: { id: category.id, descendants: input.include_descendants ?? true },
        search: input.search,
        channel: channel?.id,
        sort: [{ field: strategy, direction: 'asc' as const, nulls: 'last' as const }],
      };
      const offset = input.after
        ? Number(context.cursors.verify(input.after, cursorQuery)[0] ?? 0)
        : 0;
      const cats = categorySet(environment.id, category.path, input.include_descendants ?? true);
      const search = input.search
        ? sql`and (p.name ilike ${`%${input.search.replaceAll(/[%_\\]/g, '\\$&')}%`} or p.slug ilike ${`%${input.search.replaceAll(/[%_\\]/g, '\\$&')}%`})`
        : sql``;
      const effective =
        strategy === 'default' ? await effectiveSort(environment.id, category.path) : strategy;
      const order = strategyOrder(effective, channel?.id);
      // BR-F08-22: pins lead the default sort only.
      const pinOrder = strategy === 'default' ? sql`pin.position asc nulls last,` : sql``;
      const rows = await db.execute<ProductRow>(sql`
        select p.id, p.name, p.slug, p.status, p.primary_category_id,
          coalesce(p.primary_category_id in ${cats}, false) as is_primary,
          exists (select 1 from product_category pc
                  where pc.product_id = p.id and pc.category_id in ${cats}) as is_additional,
          coalesce(
            case when p.primary_category_id in ${cats} then p.primary_category_id end,
            (select pc.category_id from product_category pc
              where pc.product_id = p.id and pc.category_id in ${cats}
              order by pc.sort_order limit 1)) as via_category_id,
          pin.position as pinned_position,
          ${channel ? sql`coalesce(l.is_visible_cached, false)` : sql`null::boolean`} as visible
        from product p
        ${
          channel
            ? sql`left join product_channel_listing l on l.product_id = p.id and l.channel_id = ${channel.id}`
            : sql`left join product_channel_listing l on false`
        }
        left join category_product_pin pin on pin.product_id = p.id and pin.category_id = ${category.id}
        where p.environment_id = ${environment.id} and p.deleted_at is null
          and (p.primary_category_id in ${cats}
               or exists (select 1 from product_category pc
                          where pc.product_id = p.id and pc.category_id in ${cats}))
          ${search}
        order by ${pinOrder} ${order}
        limit ${first + 1} offset ${offset}`);
      const items = rows.rows.slice(0, first).map((row) => ({
        id: prd(row.id),
        name: row.name,
        slug: row.slug,
        status: row.status,
        primary_category: row.primary_category_id ? cat(row.primary_category_id) : null,
        membership: {
          primary: row.is_primary,
          additional: row.is_additional,
          via_category_id: cat(row.via_category_id),
        },
        pinned_position: row.pinned_position,
        visible_in_channel: row.visible,
      }));
      const hasNext = rows.rows.length > first;
      const sign = (position: number) => context.cursors.sign(cursorQuery, [position]);
      return {
        items,
        page_info: {
          has_next_page: hasNext,
          has_previous_page: offset > 0,
          start_cursor: items.length > 0 ? sign(offset) : null,
          end_cursor: items.length > 0 ? sign(offset + items.length) : null,
        },
      };
    }) satisfies OperationHandler<typeof categoryProducts>,
  };
}

/** The sort of the nearest ancestor-or-self with one; `best_selling` at the root (BR-F08-15). */
export async function effectiveSort(environmentId: string, path: string): Promise<ListingStrategy> {
  const ids = path.split('/').filter((part) => part !== '');
  const rows = await db.execute<{ id: string; default_sort: string | null }>(sql`
    select id, default_sort from category
    where environment_id = ${environmentId} and id in (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  const byId = new Map(rows.rows.map((row) => [row.id, row.default_sort]));
  for (const id of ids.toReversed()) {
    const sort = byId.get(id);
    if (sort) return sort as ListingStrategy;
  }
  return 'best_selling';
}
