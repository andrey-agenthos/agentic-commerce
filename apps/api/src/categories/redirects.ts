import { db, inArray, schema } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { CATEGORY_ROUTE_PREFIX, type RedirectRequest, type RedirectService } from './ports.js';
import { idsOfPath, loadByIds, type CategoryRow } from './tree.js';

/** The storefront paths of a set of categories at one moment (BR-F08-12). */
export type PathSnapshot = Map<
  string,
  { categoryId: string; locale: string | undefined; path: string; visible: boolean }
>;

const keyOf = (id: string, locale: string | undefined) => `${id}|${locale ?? ''}`;

/**
 * The default and localized paths of `nodes` with their effective visibility. Taken before a
 * change and after it, the two snapshots say which redirects are due.
 */
export async function snapshotPaths(
  environmentId: string,
  nodes: readonly CategoryRow[],
): Promise<PathSnapshot> {
  const snapshot: PathSnapshot = new Map();
  if (nodes.length === 0) return snapshot;
  const chainIds = new Set<string>();
  for (const node of nodes) for (const id of idsOfPath(node.path)) chainIds.add(id);
  const chain = await loadByIds(environmentId, [...chainIds]);
  const translations = await db
    .select({
      category_id: schema.categoryTranslation.category_id,
      locale: schema.categoryTranslation.locale,
      slug_path: schema.categoryTranslation.slug_path,
      status: schema.categoryTranslation.status,
    })
    .from(schema.categoryTranslation)
    .where(
      inArray(
        schema.categoryTranslation.category_id,
        nodes.map((node) => node.id),
      ),
    );
  for (const node of nodes) {
    const visible = idsOfPath(node.path).every((id) => chain.get(id)?.is_visible ?? true);
    snapshot.set(keyOf(node.id, undefined), {
      categoryId: node.id,
      locale: undefined,
      path: node.slug_path,
      visible,
    });
  }
  for (const row of translations) {
    if (row.slug_path === null || row.status !== 'published') continue;
    const visible = snapshot.get(keyOf(row.category_id, undefined))?.visible ?? true;
    snapshot.set(keyOf(row.category_id, row.locale), {
      categoryId: row.category_id,
      locale: row.locale,
      path: row.slug_path,
      visible,
    });
  }
  return snapshot;
}

/** The redirects from paths of `before` that changed in `after` (301, old → new). */
export function redirectsBetween(
  before: PathSnapshot,
  after: PathSnapshot,
  reason: RedirectRequest['reason'],
): RedirectRequest[] {
  const out: RedirectRequest[] = [];
  for (const [key, old] of before) {
    if (!old.visible) continue;
    const current = after.get(key) ?? after.get(keyOf(old.categoryId, undefined));
    if (!current || current.path === old.path) continue;
    out.push({
      from: `${CATEGORY_ROUTE_PREFIX}${old.path}`,
      to: `${CATEGORY_ROUTE_PREFIX}${current.path}`,
      ...(old.locale === undefined ? {} : { locale: old.locale }),
      reason,
      categoryId: old.categoryId,
    });
  }
  return out;
}

export async function sendRedirects(
  service: RedirectService,
  redirects: readonly RedirectRequest[],
  context: OperationContext,
): Promise<void> {
  if (redirects.length > 0) await service.create(redirects, context);
}
