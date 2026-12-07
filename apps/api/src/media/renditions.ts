// F09.4 pre-generation (§5.5, §8.2 step 12): presets with `pregenerate` get persisted renditions
// of every image at upload, in the formats a browser may ask for, so the first request after
// publishing is already a cache hit. The rows are queued where the asset becomes ready; the
// runner renders them outside any transaction, like the ingestion pipeline.
import { encodePublicId } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import {
  CONTENT_TYPES,
  type OutputFormat,
  presetParams,
  presetParamsHash,
  renderImage,
} from '@commerce/media';
import type { MediaDependencies } from './ports.js';
import type { AssetRow } from './present.js';

type VersionRow = typeof schema.assetVersion.$inferSelect;
type PresetRow = typeof schema.imageTransformPreset.$inferSelect;
const EXTENSION: Record<OutputFormat, string> = {
  avif: 'avif',
  webp: 'webp',
  jpeg: 'jpg',
  png: 'png',
  gif: 'gif',
};
const MAX_ATTEMPTS = 5;
const STUCK_MS = 10 * 60_000;

/** The formats one preset is rendered in: its own when it names one, else what `f_auto` can yield. */
export function renditionFormats(preset: PresetRow, asset: AssetRow): OutputFormat[] {
  const stated = preset.params['f'];
  if (typeof stated === 'string' && stated !== 'auto') {
    if (stated === 'original') return [formatOfMime(asset.mime_type)];
    return [stated as OutputFormat];
  }
  return ['avif', 'webp', asset.has_alpha === true ? 'png' : 'jpeg'];
}

function formatOfMime(mime: string | null): OutputFormat {
  switch (mime ?? '') {
    case 'image/png':
      return 'png';
    case 'image/webp':
      return 'webp';
    case 'image/gif':
      return 'gif';
    case 'image/avif':
      return 'avif';
    default:
      return 'jpeg';
  }
}

/** Queues the renditions of a ready image version; call inside the environment's scope. */
export async function queueRenditions(asset: AssetRow, version: VersionRow): Promise<number> {
  if (asset.kind !== 'image' || asset.is_animated === true) return 0;
  const presets = await db
    .select()
    .from(schema.imageTransformPreset)
    .where(eq(schema.imageTransformPreset.pregenerate, true));
  const settings = (await db.select().from(schema.mediaSettings).limit(1))[0];
  if (!settings) return 0;
  const identity = {
    assetId: encodePublicId('ast', asset.id),
    versionId: version.id,
    rev: asset.delivery_rev,
  };
  const rows: (typeof schema.assetRendition.$inferInsert)[] = [];
  for (const preset of presets) {
    if (!preset.applies_to.includes('image')) continue;
    const hash = presetParamsHash(preset.params, identity, { autoFormat: settings.auto_format });
    for (const format of renditionFormats(preset, asset)) {
      rows.push({
        asset_id: asset.id,
        asset_version_id: version.id,
        role: 'image_preset',
        preset_id: preset.id,
        params_hash: hash,
        format,
        mime_type: CONTENT_TYPES[format],
        label: preset.slug,
      });
    }
  }
  if (rows.length === 0) return 0;
  const inserted = await db
    .insert(schema.assetRendition)
    .values(rows)
    .onConflictDoNothing()
    .returning({ id: schema.assetRendition.id });
  return inserted.length;
}

/** The ready pre-generated rendition of a preset URL, when there is one. */
export async function findRendition(input: {
  versionId: string;
  presetId: string;
  paramsHash: string;
  format: OutputFormat;
}): Promise<string | null> {
  const rows = await db
    .select({ key: schema.assetRendition.storage_key })
    .from(schema.assetRendition)
    .where(
      sql`${schema.assetRendition.asset_version_id} = ${input.versionId}
        and ${schema.assetRendition.preset_id} = ${input.presetId}
        and ${schema.assetRendition.params_hash} = ${input.paramsHash}
        and ${schema.assetRendition.format} = ${input.format}
        and ${schema.assetRendition.role} = 'image_preset'
        and ${schema.assetRendition.status} = 'ready'`,
    )
    .limit(1);
  return rows[0]?.key ?? null;
}

interface Claim {
  id: string;
  environmentId: string;
  organizationId: string;
}

/**
 * Renders the queued preset renditions, one at a time (`FOR UPDATE SKIP LOCKED`, so any number of
 * runners share the table). A failed render is retried up to five times, then left `failed`.
 */
export class RenditionRunner {
  constructor(private readonly deps: MediaDependencies) {}

  async tick(limit = 10): Promise<number> {
    let handled = 0;
    while (handled < limit) {
      const claim = await this.claim();
      if (!claim) break;
      await this.render(claim);
      handled += 1;
    }
    return handled;
  }

  private claim(): Promise<Claim | null> {
    const at = this.deps.now();
    const stuck = new Date(at.getTime() - STUCK_MS);
    return runCrossEnv('media_rendition_claim', async () => {
      const result = await db.execute<{
        id: string;
        environment_id: string;
        organization_id: string;
      }>(sql`
        with next as (
          select r.id from asset_rendition r
           where r.role = 'image_preset' and r.attempts < ${MAX_ATTEMPTS}
             and (r.status = 'pending' or (r.status = 'processing' and r.updated_at < ${stuck}))
           order by r.created_at
           limit 1
           for update skip locked)
        update asset_rendition r
           set status = 'processing', attempts = r.attempts + 1, updated_at = ${at}
          from next, environment e
         where r.id = next.id and e.id = r.environment_id
        returning r.id, r.environment_id, e.organization_id`);
      const row = result.rows[0];
      return row
        ? { id: row.id, environmentId: row.environment_id, organizationId: row.organization_id }
        : null;
    });
  }

  private async render(claim: Claim): Promise<void> {
    const scope = {
      kind: 'environment' as const,
      organizationId: claim.organizationId,
      environmentId: claim.environmentId,
    };
    const loaded = await runInScope(scope, async () => {
      const rendition = (
        await db
          .select()
          .from(schema.assetRendition)
          .where(eq(schema.assetRendition.id, claim.id))
          .limit(1)
      )[0];
      if (!rendition?.asset_version_id || !rendition.preset_id) return null;
      const [version, asset, preset, settings] = await Promise.all([
        db
          .select()
          .from(schema.assetVersion)
          .where(eq(schema.assetVersion.id, rendition.asset_version_id))
          .limit(1),
        db.select().from(schema.asset).where(eq(schema.asset.id, rendition.asset_id)).limit(1),
        db
          .select()
          .from(schema.imageTransformPreset)
          .where(eq(schema.imageTransformPreset.id, rendition.preset_id))
          .limit(1),
        db.select().from(schema.mediaSettings).limit(1),
      ]);
      return {
        rendition,
        version: version[0],
        asset: asset[0],
        preset: preset[0],
        settings: settings[0],
      };
    });
    const finish = (patch: Partial<typeof schema.assetRendition.$inferInsert> | 'drop') =>
      runInScope(scope, async () => {
        if (patch === 'drop') {
          await db.delete(schema.assetRendition).where(eq(schema.assetRendition.id, claim.id));
          return;
        }
        await db
          .update(schema.assetRendition)
          .set(patch)
          .where(eq(schema.assetRendition.id, claim.id));
      });
    if (!loaded?.version || !loaded.asset || !loaded.preset || !loaded.settings) {
      await finish('drop');
      return;
    }
    const { rendition, version, asset, preset, settings } = loaded;
    // The preset may have changed or stopped pre-generating since the row was queued.
    if (!preset.pregenerate || !preset.applies_to.includes('image')) {
      await finish('drop');
      return;
    }
    const format = (rendition.format ?? 'jpeg') as OutputFormat;
    try {
      const source = await this.deps.storage.get(version.storage_key);
      if (!source) throw new Error('SOURCE_MISSING');
      const hash = presetParamsHash(
        preset.params,
        {
          assetId: encodePublicId('ast', asset.id),
          versionId: version.id,
          rev: asset.delivery_rev,
        },
        { autoFormat: settings.auto_format },
      );
      const focal =
        asset.focal_point_x === null || asset.focal_point_y === null
          ? null
          : { x: Number(asset.focal_point_x), y: Number(asset.focal_point_y) };
      const crop = asset.default_crop;
      const out = await renderImage(source, {
        params: { ...presetParams(preset.params), f: format },
        bucket: format,
        settings: {
          maxOutputDimension: settings.max_output_dimension,
          defaultQuality: settings.default_quality,
          autoFormat: settings.auto_format,
        },
        focal,
        storedCrop: crop ? [crop.x, crop.y, crop.w, crop.h] : null,
        storedRotation: asset.rotation,
        maxInputPixels: settings.max_image_megapixels * 1_000_000,
      });
      const key = `env/${claim.environmentId}/renditions/${asset.id}/v${String(version.version_number)}/${preset.slug}-${hash}.${EXTENSION[out.format]}`;
      await this.deps.storage.put(key, out.body, out.contentType);
      await finish({
        status: 'ready',
        storage_key: key,
        params_hash: hash,
        format,
        mime_type: out.contentType,
        bytes: out.body.length,
        width: out.width,
        height: out.height,
        error_code: null,
      });
    } catch (error) {
      const code = error instanceof Error ? error.message.slice(0, 100) : 'RENDER_FAILED';
      await finish({
        status: rendition.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
        error_code: code,
      });
    }
  }
}
