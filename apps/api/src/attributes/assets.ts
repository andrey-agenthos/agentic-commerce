import { and, db, eq, isNull, schema } from '@commerce/db';
import { syncAssetUsages } from '../media/usages.js';
import type { AttributeAssets, FileAssetInfo, SwatchAssetInfo, UrlImportResult } from './ports.js';

const KINDS: Partial<Record<schema.AssetKind, FileAssetInfo['kind']>> = {
  document: 'document',
  image: 'image',
  video: 'video',
  audio: 'audio',
  model_3d: 'model_3d',
};

/** The F09 library as attribute values use it: swatch images and `file` values. */
export class MediaAttributeAssets implements AttributeAssets {
  async lookup(assetId: string): Promise<SwatchAssetInfo | null> {
    const row = await live(assetId);
    if (!row) return null;
    return { kind: row.kind === 'image' ? 'image' : 'other', ready: row.status === 'ready' };
  }

  async lookupFile(assetId: string): Promise<FileAssetInfo | null> {
    const row = await live(assetId);
    if (!row) return null;
    return {
      id: row.id,
      status:
        row.status === 'ready'
          ? 'ready'
          : row.status === 'failed' || row.status === 'quarantined'
            ? 'failed'
            : 'processing',
      mimeType: row.mime_type ?? 'application/octet-stream',
      bytes: row.bytes ?? 0,
      filename: row.original_filename ?? row.name,
      kind: KINDS[row.kind] ?? 'other',
      isPrivate: row.visibility === 'private',
    };
  }

  recordUsage(valueId: string, assetId: string | null): Promise<void> {
    return record(valueId, 'swatch', assetId);
  }

  recordFileUsage(valueId: string, assetId: string | null): Promise<void> {
    return record(valueId, 'file', assetId);
  }

  /** F09 imports run in the background, so a value names an asset that is already in the library. */
  importFromUrl(): Promise<UrlImportResult> {
    return Promise.resolve({ status: 'pending', sessionId: 'unavailable' });
  }
}

async function live(assetId: string) {
  const [row] = await db
    .select()
    .from(schema.asset)
    .where(and(eq(schema.asset.id, assetId), isNull(schema.asset.deleted_at)))
    .limit(1);
  return row;
}

async function record(valueId: string, field: string, assetId: string | null): Promise<void> {
  await syncAssetUsages({
    entityType: 'attribute_value',
    entityId: valueId,
    field,
    refs: assetId === null ? [] : [{ assetId }],
  });
}
