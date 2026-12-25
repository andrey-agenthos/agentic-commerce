import { cleanupPins } from './pins.js';
import {
  ApiError,
  assertExpectedVersion,
  CATEGORY_DELETE_SYNC_CATEGORIES,
  CATEGORY_DELETE_SYNC_PRODUCTS,
  CATEGORY_MOVED_LISTED_DESCENDANTS,
  categoryError,
  encodePublicId,
  type CategoryDeleteImpact,
  type categoryBulkDelete,
  type categoryBulkMove,
  type categoryDelete,
  type categoryMove,
  type categoryReorder,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  runBulk,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { actorColumns } from './category.handlers.js';
import { countMemberships, removeMemberships } from './membership.js';
import { CATEGORY_ROUTE_PREFIX, type CategoryDependencies, type RedirectRequest } from './ports.js';
import { presentMany, presentOne, snapshotOf } from './present.js';
import { redirectsBetween, sendRedirects, snapshotPaths } from './redirects.js';
import {
  appendedSort,
  assertDepth,
  childrenOf,
  findCategory,
  heightOf,
  lockTree,
  pathFor,
  placeBetween,
  recomputeLocalizedPaths,
  recountChildren,
  slugPathFor,
  subtreeOf,
  type CategoryRow,
} from './tree.js';

// F08 §8.2, §8.3, §8.5 (slice F08.2): move, reorder and delete with strategies. Every operation
// holds the tree lock of the environment; the helpers below assume the caller holds it.

type DeleteInput = Parameters<OperationHandler<typeof categoryDelete>>[0];

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
const cat = (id: string) => encodePublicId('cat', id);

type MoveResult = { node: CategoryRow; subtreeSize: number };

export function treeHandlers(deps: CategoryDependencies) {
  async function applyRenumber(environmentId: string, renumber: Map<string, number>) {
    for (const [id, sort] of renumber) {
      await db
        .update(schema.category)
        .set({ sort_order: sort })
        .where(and(eq(schema.category.environment_id, environmentId), eq(schema.category.id, id)));
    }
  }

  // -------------------------------------------------------------------------------------------
  // move (§8.3)

  /** Moves `node` (loaded and locked by the caller) under `newParent` (null = root). */
  async function moveNode(
    context: OperationContext,
    node: CategoryRow,
    newParent: CategoryRow | null,
    options: { position?: number | undefined; createRedirects: boolean },
  ): Promise<MoveResult> {
    const environment = environmentOf(context);
    if (newParent && (newParent.id === node.id || newParent.path.startsWith(node.path))) {
      throw categoryError('CATEGORY_CYCLE', 'parent_id');
    }
    const subtree = await subtreeOf(environment.id, node.path);
    const newDepth = newParent ? newParent.depth + 1 : 0;
    assertDepth(newDepth + heightOf(subtree, node) + 1);
    const sameParent = (newParent?.id ?? null) === node.parent_id;
    if (newParent && !sameParent && newParent.children_count >= 1000) {
      throw new ApiError({
        code: 'PLAN_LIMIT_EXCEEDED',
        field: 'parent_id',
        details: { limit: 1000, reason: 'children_per_category' },
      });
    }
    const before = options.createRedirects ? await snapshotPaths(environment.id, subtree) : null;
    const oldPath = node.path;
    const oldSlugPath = node.slug_path;
    const newPath = pathFor(newParent?.path ?? null, node.id);
    const newSlugPath = slugPathFor(newParent?.slug_path ?? null, node.slug);
    const delta = newDepth - node.depth;
    const moved = oldPath !== newPath;
    if (moved) {
      await db.execute(
        sql`update category
            set parent_id = case when id = ${node.id} then ${newParent?.id ?? null}::uuid else parent_id end,
                path = ${newPath} || substr(path, ${oldPath.length + 1}),
                depth = depth + ${delta},
                slug_path = ${newSlugPath} || substr(slug_path, ${oldSlugPath.length + 1}),
                version = version + 1, updated_at = now(),
                updated_by_type = ${context.principal.actor.type},
                updated_by_id = ${context.principal.actor.id}
            where environment_id = ${environment.id} and path like ${`${escapeLike(oldPath)}%`}`,
      );
    }
    // Sort among the new siblings (§8.2).
    const siblings = (
      await childrenOf(environment.id, newParent?.id ?? null, { lock: true })
    ).filter((sibling) => sibling.id !== node.id);
    let sort = node.sort_order;
    if (options.position !== undefined) {
      const placed = placeBetween(siblings, options.position);
      sort = placed.sort;
      if (placed.renumber) await applyRenumber(environment.id, placed.renumber);
    } else if (!sameParent) {
      sort = appendedSort(siblings);
    }
    const [updated] = await db
      .update(schema.category)
      .set({
        parent_id: newParent?.id ?? null,
        sort_order: sort,
        ...(moved ? {} : { version: sql`${schema.category.version} + 1` }),
        updated_at: new Date(),
        ...actorColumns(context),
      })
      .where(eq(schema.category.id, node.id))
      .returning();
    if (!updated) throw notFound();
    if (moved) {
      await recomputeLocalizedPaths(environment.id, updated.path);
      await recountChildren(environment.id, [node.parent_id, newParent?.id ?? null]);
    }
    const after = await findCategory(environment.id, cat(node.id));
    if (moved) {
      // BR-F08-23: the old ancestors no longer hold the subtree's products, so their pins go.
      const oldAncestors = oldPath.split('/').filter((part) => part !== '' && part !== node.id);
      await cleanupPins(environment.id, oldAncestors, context);
    }
    if (before) {
      const snapshotAfter = await snapshotPaths(
        environment.id,
        await subtreeOf(environment.id, after.path),
      );
      await sendRedirects(
        deps.redirects,
        redirectsBetween(before, snapshotAfter, 'category_moved'),
        context,
      );
    }
    if (moved) {
      const descendants = subtree.filter((row) => row.id !== node.id).map((row) => cat(row.id));
      await emit(context, 'category.moved', node.id, {
        category: {
          id: cat(node.id),
          name: after.name,
          slug: after.slug,
          slug_path: after.slug_path,
          depth: after.depth,
        },
        old_parent_id: node.parent_id === null ? null : cat(node.parent_id),
        new_parent_id: newParent === null ? null : cat(newParent.id),
        old_slug_path: oldSlugPath,
        new_slug_path: after.slug_path,
        subtree_size: subtree.length,
        descendant_ids: descendants.slice(0, CATEGORY_MOVED_LISTED_DESCENDANTS),
        truncated: descendants.length > CATEGORY_MOVED_LISTED_DESCENDANTS,
      });
    }
    const changes: Record<string, [unknown, unknown]> = {
      ...diffFields(node, after, ['sort_order', 'slug_path']),
    };
    if (node.parent_id !== after.parent_id) {
      changes['parent_id'] = [
        node.parent_id === null ? null : cat(node.parent_id),
        after.parent_id === null ? null : cat(after.parent_id),
      ];
    }
    await emit(context, 'category.updated', node.id, await snapshotOf(after), changes);
    await writeAudit(deps.audit, context, {
      operation: 'category.move',
      action: 'update',
      resource: { type: 'category', id: node.id, display: node.name },
      before: node,
      after,
      context: { subtree_size: subtree.length },
    });
    return { node: after, subtreeSize: subtree.length };
  }

  async function parentOf(environmentId: string, ref: string | null | undefined, field: string) {
    if (ref === null || ref === undefined) return null;
    return findCategory(environmentId, ref, { lock: true, field });
  }

  // -------------------------------------------------------------------------------------------
  // delete (§8.5)

  type DeleteOutcome = { impact: CategoryDeleteImpact; deletedIds: string[] } | { bulkId: string };

  async function deleteOne(
    context: OperationContext,
    ref: string,
    input: Pick<
      DeleteInput,
      'children_strategy' | 'products_strategy' | 'reassign_to_id' | 'force' | 'create_redirects'
    >,
    options: { dryRun: boolean; field?: string },
  ): Promise<DeleteOutcome> {
    const environment = environmentOf(context);
    const childrenStrategy = input.children_strategy ?? 'move_to_parent';
    const productsStrategy = input.products_strategy ?? 'reassign_to_parent';
    const createRedirects = input.create_redirects !== false;
    const node = await findCategory(environment.id, ref, {
      lock: true,
      field: options.field ?? 'id',
    });
    const deleted =
      childrenStrategy === 'delete_subtree' ? await subtreeOf(environment.id, node.path) : [node];
    const deletedIds = deleted.map((row) => row.id);
    const deletedSet = new Set(deletedIds);
    let target: CategoryRow | null = null;
    if (productsStrategy === 'reassign_to') {
      if (!input.reassign_to_id) throw invalid('reassign_to_id', 'required');
      target = await findCategory(environment.id, input.reassign_to_id, {
        lock: true,
        field: 'reassign_to_id',
      });
      if (deletedSet.has(target.id)) throw invalid('reassign_to_id', 'target_being_deleted');
    } else if (productsStrategy === 'reassign_to_parent' && node.parent_id !== null) {
      target = await findCategory(environment.id, cat(node.parent_id), { lock: true });
    }
    const references = await deps.references.find(deletedIds);
    const blocking = references.filter((reference) => reference.blocking);
    const memberships = await countMemberships(environment.id, deletedIds);
    const primaryCount = await deps.products.countPrimary(deletedIds);
    const impact: CategoryDeleteImpact = {
      categories_deleted: deleted.length,
      children_moved: childrenStrategy === 'move_to_parent' ? node.children_count : 0,
      products_primary_reassigned: primaryCount,
      additional_memberships_removed: memberships.additional,
      pins_removed: memberships.pins,
      references: references.map((reference) => ({
        module: reference.module,
        entity_type: reference.entityType,
        id: reference.id,
        name: reference.name,
        status: reference.status,
        blocking: reference.blocking,
      })),
    };
    if (options.dryRun) return { impact, deletedIds: deletedIds.map(cat) };
    if (blocking.length > 0) {
      if (!input.force) {
        throw new ApiError({
          code: 'DEPENDENCY',
          details: { references: impact.references.filter((r) => r.blocking) },
        });
      }
      if (!context.principal.permissions.has('discounts:write')) {
        throw new ApiError({
          code: 'PERMISSION_DENIED',
          details: { required: ['discounts:write'] },
        });
      }
    }
    if (
      primaryCount > CATEGORY_DELETE_SYNC_PRODUCTS ||
      deleted.length > CATEGORY_DELETE_SYNC_CATEGORIES
    ) {
      const bulkId = await deps.bulk.enqueue({
        kind: 'category_delete',
        payload: { id: cat(node.id), ...input },
        environmentId: environment.id,
        actor: { type: context.principal.actor.type, id: context.principal.actor.id },
        requestId: context.requestId,
      });
      return { bulkId };
    }
    if (blocking.length > 0) await deps.references.remove(deletedIds, context);

    // Snapshots first: the nodes are gone afterwards.
    const snapshots = new Map<string, Awaited<ReturnType<typeof snapshotOf>>>();
    for (const row of deleted) snapshots.set(row.id, await snapshotOf(row));
    const pathsBefore = createRedirects ? await snapshotPaths(environment.id, deleted) : null;
    // Without a category for the products the old URLs lead to the parent, if there is one.
    const heir =
      target ??
      (node.parent_id === null ? null : await findCategory(environment.id, cat(node.parent_id)));
    const targetPaths = heir ? await snapshotPaths(environment.id, [heir]) : null;

    if (childrenStrategy === 'move_to_parent') {
      const parent =
        node.parent_id === null
          ? null
          : await findCategory(environment.id, cat(node.parent_id), { lock: true });
      for (const child of await childrenOf(environment.id, node.id, { lock: true })) {
        const fresh = await findCategory(environment.id, cat(child.id), { lock: true });
        const refreshedParent = parent
          ? await findCategory(environment.id, cat(parent.id), { lock: true })
          : null;
        await moveNode(context, fresh, refreshedParent, { createRedirects });
      }
    }
    const reassigned = await deps.products.reassignPrimary(deletedIds, target?.id ?? null, context);
    await removeMemberships(environment.id, deletedIds);

    if (pathsBefore) {
      const redirects: RedirectRequest[] = [];
      const targets = [...(targetPaths?.values() ?? [])];
      for (const entry of pathsBefore.values()) {
        if (!entry.visible) continue;
        const to =
          targets.find((candidate) => candidate.locale === entry.locale) ??
          targets.find((candidate) => candidate.locale === undefined);
        redirects.push({
          from: `${CATEGORY_ROUTE_PREFIX}${entry.path}`,
          to: to ? `${CATEGORY_ROUTE_PREFIX}${to.path}` : '/',
          ...(entry.locale === undefined ? {} : { locale: entry.locale }),
          reason: 'category_deleted',
          categoryId: entry.categoryId,
          heir: { id: heir?.id ?? null, chosen: productsStrategy === 'reassign_to' },
        });
      }
      await sendRedirects(deps.redirects, redirects, context);
    }
    // Deepest first: a parent is RESTRICTed while a child exists.
    const byDepth = [...deleted].sort((a, b) => b.depth - a.depth);
    for (const row of byDepth) {
      await db.delete(schema.category).where(eq(schema.category.id, row.id));
    }
    await recountChildren(environment.id, [node.parent_id]);
    for (const row of deleted) {
      await writeAudit(deps.audit, context, {
        operation: 'category.delete',
        action: 'delete',
        resource: { type: 'category', id: row.id, display: row.name },
        before: row,
        context: {
          children_strategy: childrenStrategy,
          products_strategy: productsStrategy,
          products_reassigned: reassigned.length,
        },
      });
      await emit(context, 'category.deleted', row.id, {
        ...(snapshots.get(row.id) as NonNullable<ReturnType<typeof snapshots.get>>),
        children_strategy: childrenStrategy,
        products_strategy: productsStrategy,
        target_category_id: target ? cat(target.id) : null,
        products_reassigned: reassigned.length,
      });
    }
    return { impact, deletedIds: deletedIds.map(cat) };
  }

  // -------------------------------------------------------------------------------------------
  // handlers

  return {
    move: (async (input, context) => {
      const environment = environmentOf(context);
      await lockTree(environment.id);
      const node = await findCategory(environment.id, input.id, { lock: true, field: 'id' });
      assertExpectedVersion(node.version, input.expected_version);
      const parent = await parentOf(environment.id, input.parent_id, 'parent_id');
      const result = await moveNode(context, node, parent, {
        position: input.position,
        createRedirects: input.create_redirects !== false,
      });
      return { category: await presentOne(result.node), subtree_size: result.subtreeSize };
    }) satisfies OperationHandler<typeof categoryMove>,

    reorder: (async (input, context) => {
      const environment = environmentOf(context);
      await lockTree(environment.id);
      let parentId: string | null;
      let order: string[];
      let moving: CategoryRow | undefined;
      if (input.id !== undefined) {
        if (input.position === undefined) throw invalid('position', 'required');
        moving = await findCategory(environment.id, input.id, { lock: true, field: 'id' });
        parentId = moving.parent_id;
        const siblings = (await childrenOf(environment.id, parentId, { lock: true })).filter(
          (sibling) => sibling.id !== moving?.id,
        );
        const at = Math.min(input.position, siblings.length);
        order = siblings.map((row) => row.id);
        order.splice(at, 0, moving.id);
      } else {
        if (!input.ordered_ids) throw invalid('ordered_ids', 'required');
        const parent = await parentOf(environment.id, input.parent_id, 'parent_id');
        parentId = parent?.id ?? null;
        const siblings = await childrenOf(environment.id, parentId, { lock: true });
        const wanted: string[] = [];
        for (const [index, ref] of input.ordered_ids.entries()) {
          const row = await findCategory(environment.id, ref, {
            field: `ordered_ids[${String(index)}]`,
          });
          wanted.push(row.id);
        }
        const known = new Set(siblings.map((row) => row.id));
        if (
          wanted.length !== known.size ||
          new Set(wanted).size !== wanted.length ||
          wanted.some((id) => !known.has(id))
        ) {
          throw invalid('ordered_ids', 'not_the_siblings');
        }
        order = wanted;
      }
      const all = await childrenOf(environment.id, parentId, { lock: true });
      const byId = new Map(all.map((row) => [row.id, row]));
      const changed: CategoryRow[] = [];
      let step = 0;
      for (const id of order) {
        step += 1;
        const before = byId.get(id) as CategoryRow;
        const sort = step * 1024;
        if (before.sort_order === sort) continue;
        const [updated] = await db
          .update(schema.category)
          .set({
            sort_order: sort,
            version: sql`${schema.category.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.category.id, id))
          .returning();
        if (!updated) throw notFound();
        changed.push(updated);
        await emit(
          context,
          'category.updated',
          updated.id,
          await snapshotOf(updated),
          diffFields(before, updated, ['sort_order']),
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'category.reorder',
        action: 'update',
        resource: { type: 'category', id: order[0] ?? environment.id },
        context: { items_count: order.length, changed_count: changed.length },
      });
      return { updated: await presentMany(changed) };
    }) satisfies OperationHandler<typeof categoryReorder>,

    bulkMove: (async (input, context) => {
      const environment = environmentOf(context);
      await lockTree(environment.id);
      const parent = await parentOf(environment.id, input.parent_id, 'parent_id');
      const resolved = await Promise.all(
        input.ids.map(async (ref, index) => {
          try {
            return { index, row: await findCategory(environment.id, ref, { lock: true }) };
          } catch (error) {
            if (error instanceof ApiError) return { index, error };
            throw error;
          }
        }),
      );
      const rows = resolved.flatMap((entry) => ('row' in entry ? [entry.row] : []));
      // A node whose ancestor is also listed moves with it.
      const ignored = new Set(
        rows
          .filter((row) =>
            rows.some((other) => other.id !== row.id && row.path.startsWith(other.path)),
          )
          .map((row) => row.id),
      );
      const moved: { id: string; subtree_size: number }[] = [];
      const errors: { index: number; errors: ApiError['items'][number][] }[] = [];
      for (const entry of resolved) {
        if ('error' in entry) {
          errors.push({ index: entry.index, errors: [...entry.error.items] });
        }
      }
      const todo: { index: number; row: CategoryRow }[] = [];
      for (const entry of resolved) {
        if (entry.row && !ignored.has(entry.row.id))
          todo.push({ index: entry.index, row: entry.row });
      }
      const { results } = await runBulk(todo, 'reject_failed_rows', async (entry) => {
        const fresh = await findCategory(environment.id, cat(entry.row.id), { lock: true });
        const refreshedParent = parent
          ? await findCategory(environment.id, cat(parent.id), { lock: true })
          : null;
        return moveNode(context, fresh, refreshedParent, {
          createRedirects: input.create_redirects !== false,
        });
      });
      for (const [position, result] of results.entries()) {
        const entry = todo[position];
        if (!entry) continue;
        if (result.item)
          moved.push({ id: cat(result.item.node.id), subtree_size: result.item.subtreeSize });
        else errors.push({ index: entry.index, errors: result.errors });
      }
      return {
        moved,
        ignored: [...ignored].map(cat),
        errors: errors
          .sort((a, b) => a.index - b.index)
          .map((entry) => ({
            index: entry.index,
            errors: entry.errors,
          })),
      };
    }) satisfies OperationHandler<typeof categoryBulkMove>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      await lockTree(environment.id);
      const outcome = await deleteOne(context, input.id, input, { dryRun: input.dry_run === true });
      if ('bulkId' in outcome) return { bulk_operation_id: outcome.bulkId };
      return {
        ...outcome.impact,
        dry_run: input.dry_run === true,
        deleted_ids: outcome.deletedIds,
      };
    }) satisfies OperationHandler<typeof categoryDelete>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      await lockTree(environment.id);
      const { results } = await runBulk(input.ids, 'reject_failed_rows', async (ref, index) => {
        const outcome = await deleteOne(context, ref, input, {
          dryRun: false,
          field: `ids[${String(index)}]`,
        });
        if ('bulkId' in outcome) {
          throw new ApiError({ code: 'INVALID', details: { reason: 'too_large_for_bulk_delete' } });
        }
        return outcome.impact;
      });
      return {
        results: results.map((result) => ({
          index: result.index,
          ...(result.item ? { impact: result.item } : {}),
          errors: result.errors,
        })),
      };
    }) satisfies OperationHandler<typeof categoryBulkDelete>,
  };
}
