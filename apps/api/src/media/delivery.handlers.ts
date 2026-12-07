import {
  ApiError,
  type assetSrcset,
  type assetTransformUrl,
  type imageTransformPresetPreview,
  type mediaSrcset,
  type Srcset,
} from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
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

export function deliveryHandlers(deps: MediaDependencies) {
  return {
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

    srcset: (async (input) => {
      const asset = await findAsset(input.id);
      if (!asset) throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      return srcsetFor(deps, await deliveryContext(deps.delivery), asset, input);
    }) satisfies OperationHandler<typeof assetSrcset>,

    storefrontSrcset: (async (input) => {
      const asset = await findAsset(input.id);
      // Private, trashed and unfinished assets do not exist for the Storefront.
      if (!asset || asset.visibility !== 'public' || asset.status !== 'ready') {
        throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
      }
      return srcsetFor(deps, await deliveryContext(deps.delivery), asset, input);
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

export { mediaError };
