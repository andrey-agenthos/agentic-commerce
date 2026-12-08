import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type assetPreviewUrls,
  type assetSrcset,
  type assetTransformUrl,
  type imageTransformPresetPreview,
  type mediaAsset,
  type mediaAssets,
  type mediaSrcset,
  type PublicAsset,
  type Srcset,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import { TransformError } from '@commerce/media';
import type { OperationHandler } from '../gateway/handlers.js';
import { findAsset } from './assets.js';
import {
  assertTransformable,
  asApiError,
  buildSrcset,
  deliveryContext,
  deliveryUrl,
  findPreset,
  formatHint,
  outputSize,
  parseTransformInput,
  requiresSignature,
  resolveTransform,
  type DeliveryContext,
  type PresetRow,
} from './delivery.js';
import { mediaError } from './folders.js';
import type { MediaDependencies } from './ports.js';
import type { AssetRow } from './present.js';

/** The preset a request names, from `preset` or from `p_…` in the transform. */
async function presetFor(name: string | undefined, field: string): Promise<PresetRow | undefined> {
  if (name === undefined) return undefined;
  const preset = await findPreset(name);
  if (!preset) throw new ApiError({ code: 'NOT_FOUND', field });
  return preset;
}

async function altFor(asset: AssetRow, locale: string | undefined, deps: MediaDependencies) {
  if (locale === undefined || locale === (await deps.locales.defaultLocale())) return asset.alt;
  const rows = await db
    .select({ alt: schema.assetTranslation.alt })
    .from(schema.assetTranslation)
    .where(
      sql`${schema.assetTranslation.asset_id} = ${asset.id} and ${schema.assetTranslation.locale} = ${locale} and ${schema.assetTranslation.status} = 'published'`,
    )
    .limit(1);
  return rows[0]?.alt ?? asset.alt;
}

async function srcsetFor(
  deps: MediaDependencies,
  context: DeliveryContext,
  asset: AssetRow,
  input: {
    preset?: string | undefined;
    params?: Record<string, string | number | boolean> | undefined;
    widths?: number[] | undefined;
    sizes?: string | undefined;
    max_width?: number | undefined;
    locale?: string | undefined;
  },
): Promise<Srcset> {
  const source = assertTransformable(asset);
  const preset = await presetFor(input.preset, 'preset');
  const built = buildSrcset(context, asset, source, {
    preset,
    params: parseTransformInput(input.params),
    widths: input.widths,
    sizes: input.sizes,
    maxWidth: input.max_width,
  });
  // Alternative formats for a `<picture>` where the CDN does not vary on `Accept` (email, mostly).
  const sources = (['avif', 'webp'] as const).map((format) => {
    const entries = buildSrcset(context, asset, source, {
      preset,
      params: { ...parseTransformInput(input.params), f: format },
      widths: input.widths,
      sizes: input.sizes,
      maxWidth: input.max_width,
    });
    return { type: `image/${format}`, srcset: entries.srcset };
  });
  return {
    src: built.src,
    srcset: built.srcset,
    sizes: built.sizes,
    width: built.width,
    height: built.height,
    placeholder: {
      blurhash: asset.blurhash,
      lqip_data_uri: asset.lqip_data_uri,
      dominant_color: asset.dominant_colors?.[0]?.hex ?? null,
    },
    alt: await altFor(asset, input.locale, deps),
    entries: built.entries,
    sources,
  };
}

/** Public, finished, not trashed and not blocked by an expired license (BR-F09-71). */
function deliverable(asset: AssetRow, settings: DeliveryContext['settings']): boolean {
  return (
    asset.visibility === 'public' &&
    asset.status === 'ready' &&
    asset.deleted_at === null &&
    asset.kind === 'image' &&
    asset.width !== null &&
    asset.height !== null &&
    !(settings.license_expiry_action === 'block_delivery' && asset.license_status === 'expired')
  );
}

async function publicAsset(
  deps: MediaDependencies,
  context: DeliveryContext,
  asset: AssetRow,
  locale: string | undefined,
): Promise<PublicAsset> {
  const source = assertTransformable(asset);
  const preset = await findPreset('pdp_main');
  const resolved = resolveTransform(preset ? { p: preset.slug } : {}, preset);
  const signed = requiresSignature(context.settings, resolved, source.width);
  const translation = await translated(asset, locale, deps);
  return {
    id: encodePublicId('ast', asset.id),
    kind: 'image',
    alt: translation.alt,
    title: translation.title,
    caption: asset.caption,
    credit: asset.credit,
    width: source.width,
    height: source.height,
    focal_point:
      asset.focal_point_x === null || asset.focal_point_y === null
        ? null
        : { x: Number(asset.focal_point_x), y: Number(asset.focal_point_y) },
    placeholder: {
      blurhash: asset.blurhash,
      lqip: asset.lqip_data_uri,
      dominant_color: asset.dominant_colors?.[0]?.hex ?? null,
    },
    url: deliveryUrl(context, asset, resolved, { signed }),
  };
}

async function translated(asset: AssetRow, locale: string | undefined, deps: MediaDependencies) {
  if (locale === undefined || locale === (await deps.locales.defaultLocale())) {
    return { alt: asset.alt, title: asset.title };
  }
  const rows = await db
    .select({ alt: schema.assetTranslation.alt, title: schema.assetTranslation.title })
    .from(schema.assetTranslation)
    .where(
      sql`${schema.assetTranslation.asset_id} = ${asset.id} and ${schema.assetTranslation.locale} = ${locale} and ${schema.assetTranslation.status} = 'published'`,
    )
    .limit(1);
  return { alt: rows[0]?.alt ?? asset.alt, title: rows[0]?.title ?? asset.title };
}

export function deliveryHandlers(deps: MediaDependencies) {
  return {
    storefrontAsset: (async (input) => {
      const context = await deliveryContext(deps.delivery);
      const found = (
        await db
          .select()
          .from(schema.asset)
          .where(sql`${schema.asset.id} = ${decodeAsset(input.id)}`)
      )[0];
      if (!found || !deliverable(found, context.settings)) {
        throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      }
      return publicAsset(deps, context, found, input.locale);
    }) satisfies OperationHandler<typeof mediaAsset>,

    storefrontAssets: (async (input) => {
      const context = await deliveryContext(deps.delivery);
      const uuids = input.ids.flatMap((id) => decodePublicId('ast', id) ?? []);
      const rows = await db.select().from(schema.asset).where(inArray(schema.asset.id, uuids));
      const byId = new Map(rows.map((row) => [row.id, row]));
      const items: PublicAsset[] = [];
      for (const uuid of uuids) {
        const row = byId.get(uuid);
        if (row && deliverable(row, context.settings)) {
          items.push(await publicAsset(deps, context, row, input.locale));
        }
      }
      return { items };
    }) satisfies OperationHandler<typeof mediaAssets>,

    transformUrl: (async (input) => {
      const asset = await findAsset(input.id);
      if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      const source = assertTransformable(asset);
      const context = await deliveryContext(deps.delivery);
      const urlParams = parseTransformInput(input.transform);
      const presetName = input.preset ?? urlParams.p;
      const resolved = resolveTransform(urlParams, await presetFor(presetName, 'preset'));
      const needed = requiresSignature(context.settings, resolved, source.width);
      const signed = needed || input.sign === true;
      const size = outputSize(asset, source, resolved.effective, context.settings);
      return {
        url: deliveryUrl(context, asset, resolved, { signed }),
        ...size,
        format_hint: formatHint(resolved.effective, context.settings),
        signed,
      };
    }) satisfies OperationHandler<typeof assetTransformUrl>,

    previewUrls: (async (input) => {
      const context = await deliveryContext(deps.delivery);
      const preset = await presetFor(input.preset ?? 'admin_grid', 'preset');
      const uuids = input.ids.map((id) => decodePublicId('ast', id));
      const known = uuids.filter((uuid): uuid is string => uuid !== undefined);
      const rows =
        known.length === 0
          ? []
          : await db.select().from(schema.asset).where(inArray(schema.asset.id, known));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: input.ids.map((id, index) => {
          const uuid = uuids[index];
          const row = uuid === undefined ? undefined : byId.get(uuid);
          const previewable =
            row !== undefined &&
            row.kind === 'image' &&
            row.status === 'ready' &&
            row.deleted_at === null &&
            row.visibility === 'public' &&
            row.width !== null &&
            row.height !== null;
          if (!previewable) return { id, url: null, width: null, height: null };
          const source = { width: row.width ?? 0, height: row.height ?? 0 };
          const resolved = resolveTransform({}, preset);
          const signed = requiresSignature(context.settings, resolved, source.width);
          const size = outputSize(row, source, resolved.effective, context.settings);
          return { id, url: deliveryUrl(context, row, resolved, { signed }), ...size };
        }),
      };
    }) satisfies OperationHandler<typeof assetPreviewUrls>,

    srcset: (async (input) => {
      const asset = await findAsset(input.id);
      if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      return srcsetFor(deps, await deliveryContext(deps.delivery), asset, input);
    }) satisfies OperationHandler<typeof assetSrcset>,

    storefrontSrcset: (async (input) => {
      const asset = await findAsset(input.id);
      // Private, trashed and unfinished assets do not exist for the Storefront.
      const context = await deliveryContext(deps.delivery);
      if (!asset || !deliverable(asset, context.settings)) {
        throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      }
      return srcsetFor(deps, context, asset, input);
    }) satisfies OperationHandler<typeof mediaSrcset>,

    preview: (async (input) => {
      const asset = await findAsset(input.asset_id);
      if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'asset_id' });
      const source = assertTransformable(asset);
      const context = await deliveryContext(deps.delivery);
      const urlParams = parseTransformInput(input.params);
      if (urlParams.p !== undefined) {
        throw asApiError(new TransformError('TRANSFORM_PARAM_INVALID', 'a preview takes no p'));
      }
      const resolved = resolveTransform(urlParams, undefined);
      const size = outputSize(asset, source, resolved.effective, context.settings);
      const expiresAt = new Date(deps.now().getTime() + 10 * 60_000);
      return {
        url: deliveryUrl(context, asset, resolved, { signed: true }),
        ...size,
        // About 0.25 bytes per pixel at the default quality, never less than a placeholder.
        bytes_estimate: Math.max(1024, Math.round(size.width * size.height * 0.25)),
        expires_at: expiresAt.toISOString(),
      };
    }) satisfies OperationHandler<typeof imageTransformPresetPreview>,
  };
}

function decodeAsset(id: string): string {
  return decodePublicId('ast', id) ?? '00000000-0000-0000-0000-000000000000';
}

export { mediaError };
