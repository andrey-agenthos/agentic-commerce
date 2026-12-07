import {
  ApiError,
  encodePublicId,
  type assetBulkDelete,
  type assetDelete,
  type assetEmptyTrash,
  type assetPurge,
  type assetRestore,
  type assetUsages,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { requireAsset } from './assets.js';
import type { MediaDependencies } from './ports.js';
import { presentAssets } from './present.js';
import { actorFromContext, emptyTrash, purgeAsset, restoreAsset, trashAsset } from './trash.js';
import { USAGE_ENTITIES } from './usages.js';

export function trashHandlers(deps: MediaDependencies, audit: AuditWriter) {
  return {
    delete: (async (input, context) => {
      const { detached } = await trashAsset(
        input.id,
        input.on_usage,
        actorFromContext(context),
        deps,
        audit,
      );
      return { status: 'trashed' as const, job_id: null, detached_usages: detached };
    }) satisfies OperationHandler<typeof assetDelete>,

    bulkDelete: (async (input, context) => {
      const actor = actorFromContext(context);
      const items = [];
      for (const id of input.ids) {
        try {
          // One transaction per request: a failed item must not leave half a detach behind.
          const outcome = await db.transaction(() =>
            trashAsset(id, input.on_usage, actor, deps, audit),
          );
          const [asset] = await presentAssets([outcome.row]);
          items.push({ id, ok: true, error: null, asset: asset ?? null });
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
          items.push({
            id,
            ok: false,
            error: { code: error.items[0]?.code ?? 'INVALID', message: error.message },
            asset: null,
          });
        }
      }
      return { items };
    }) satisfies OperationHandler<typeof assetBulkDelete>,

    restore: (async (input, context) => {
      const row = await restoreAsset(input.id, actorFromContext(context), audit);
      const [asset] = await presentAssets([row]);
      if (!asset) throw new ApiError({ code: 'INTERNAL' });
      return asset;
    }) satisfies OperationHandler<typeof assetRestore>,

    purge: (async (input, context) => {
      const row = await requireAsset(input.id, { lock: true, includeTrashed: true });
      const freed = await purgeAsset(row, actorFromContext(context), deps, audit);
      return { purged: true as const, bytes_freed: freed };
    }) satisfies OperationHandler<typeof assetPurge>,

    emptyTrash: (async (_input, context) => {
      const outcome = await emptyTrash(actorFromContext(context), deps, audit);
      return { ...outcome, job_id: null };
    }) satisfies OperationHandler<typeof assetEmptyTrash>,

    usages: (async (input) => {
      const row = await requireAsset(input.id, { includeTrashed: true });
      const [{ n } = { n: 0 }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.assetUsage)
        .where(eq(schema.assetUsage.asset_id, row.id));
      const rows = await db
        .select()
        .from(schema.assetUsage)
        .where(
          input.after === undefined
            ? eq(schema.assetUsage.asset_id, row.id)
            : sql`${schema.assetUsage.asset_id} = ${row.id} and ${schema.assetUsage.id} > ${input.after}`,
        )
        .orderBy(schema.assetUsage.id)
        .limit(input.first + 1);
      const page = rows.slice(0, input.first);
      return {
        total: n,
        next_after: rows.length > input.first ? (page.at(-1)?.id ?? null) : null,
        items: page.map((usage) => {
          const entity = USAGE_ENTITIES[usage.entity_type];
          const publicId = entity?.prefix
            ? encodePublicId(entity.prefix, usage.entity_id)
            : usage.entity_id;
          return {
            id: usage.id,
            entity_type: usage.entity_type,
            entity_id: publicId,
            entity_label: null,
            field: usage.field,
            locale: usage.locale,
            sub_ref: usage.sub_ref,
            is_storefront_visible: usage.is_storefront_visible,
            detachable: entity?.detachable === true,
            url_in_dashboard: entity?.dashboardPath?.replace('{id}', publicId) ?? null,
            created_at: usage.created_at.toISOString(),
          };
        }),
      };
    }) satisfies OperationHandler<typeof assetUsages>,
  };
}
