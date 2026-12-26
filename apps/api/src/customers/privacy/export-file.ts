import {
  ApiError,
  assetDelete,
  assetPurge,
  assetSignedUrl,
  assetUploadInline,
  decodePublicId,
  encodePublicId,
} from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import type { OperationContext, OperationHandlers } from '../../gateway/handlers.js';
import { invoke } from '../../gateway/invoke.js';
import { syncAssetUsages } from '../../media/usages.js';

// F14 §8.16 the export file as a private F09 asset, reached through F09's own operations. The
// permissions of the data request are enough (like F18 invoices and F17 labels).

function withAssets(context: OperationContext): OperationContext {
  return {
    ...context,
    principal: {
      ...context.principal,
      permissions: new Set([
        ...context.principal.permissions,
        'assets:read',
        'assets:read_private',
        'assets:write',
        'assets:delete',
      ]),
    },
  };
}

const usage = (requestId: string, assetId: string | null) =>
  syncAssetUsages({
    entityType: 'gdpr_request',
    entityId: requestId,
    field: 'export',
    refs: assetId === null ? [] : [{ assetId }],
    isStorefrontVisible: false,
  });

export async function storeExportFile(
  handlers: OperationHandlers,
  context: OperationContext,
  request: Pick<schema.GdprRequestRow, 'id'>,
  bytes: Buffer,
): Promise<string> {
  const uploaded = await invoke(
    handlers,
    assetUploadInline,
    {
      filename: `data-export-${encodePublicId('gdr', request.id)}.zip`,
      content_base64: bytes.toString('base64'),
      declared_mime_type: 'application/zip',
      visibility: 'private',
    },
    withAssets(context),
  );
  const id = decodePublicId('ast', uploaded.asset.id);
  if (id === undefined) throw new ApiError({ code: 'INTERNAL' });
  await usage(request.id, id);
  return id;
}

export async function signExportFile(
  handlers: OperationHandlers,
  context: OperationContext,
  assetId: string,
  ttlSeconds: number,
  now: Date,
): Promise<{ url: string; expires_at: string }> {
  const signed = await invoke(
    handlers,
    assetSignedUrl,
    {
      id: encodePublicId('ast', assetId),
      type: 'original',
      ttl_s: ttlSeconds,
      download: true,
      filename: 'data-export',
    },
    withAssets(context),
  );
  return {
    url: signed.url,
    expires_at: signed.expires_at ?? new Date(now.getTime() + ttlSeconds * 1000).toISOString(),
  };
}

/** Deletes the file for good; the request keeps its record without it. */
export async function deleteExportFile(
  handlers: OperationHandlers,
  context: OperationContext,
  request: Pick<schema.GdprRequestRow, 'id' | 'export_asset_id'>,
): Promise<void> {
  if (request.export_asset_id === null) return;
  const id = encodePublicId('ast', request.export_asset_id);
  await usage(request.id, null);
  await db
    .update(schema.gdprRequest)
    .set({ export_asset_id: null })
    .where(eq(schema.gdprRequest.id, request.id));
  await invoke(handlers, assetDelete, { id }, withAssets(context));
  await invoke(handlers, assetPurge, { id }, withAssets(context));
}
