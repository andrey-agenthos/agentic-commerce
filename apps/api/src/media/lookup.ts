import { decodePublicId } from '@commerce/contracts';
import { db, inArray, schema } from '@commerce/db';

/**
 * What other modules may ask the library about assets they reference (F21 BR-F21-11): kind,
 * visibility, whether the asset is in the trash and its pixel size (F27 BR-F27-15), by public id. Unknown ids are absent. Runs in
 * the caller's environment scope.
 */
export async function lookupAssetFacts(publicIds: readonly string[]): Promise<
  Map<
    string,
    {
      kind: string;
      status: string;
      visibility: 'public' | 'private';
      trashed: boolean;
      width: number | null;
      height: number | null;
    }
  >
> {
  const byUuid = new Map<string, string>();
  for (const id of publicIds) {
    const uuid = decodePublicId('ast', id);
    if (uuid !== undefined) byUuid.set(uuid, id);
  }
  if (byUuid.size === 0) return new Map();
  const rows = await db
    .select({
      id: schema.asset.id,
      kind: schema.asset.kind,
      status: schema.asset.status,
      visibility: schema.asset.visibility,
      deleted_at: schema.asset.deleted_at,
      width: schema.asset.width,
      height: schema.asset.height,
    })
    .from(schema.asset)
    .where(inArray(schema.asset.id, [...byUuid.keys()]));
  return new Map(
    rows.flatMap((row) => {
      const id = byUuid.get(row.id);
      return id === undefined
        ? []
        : [
            [
              id,
              {
                kind: row.kind,
                status: row.status,
                visibility: row.visibility,
                trashed: row.deleted_at !== null,
                width: row.width,
                height: row.height,
              },
            ] as const,
          ];
    }),
  );
}
