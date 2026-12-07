// F09.4 delivery service: turns an asset and a transform request into a URL, a size and a
// `srcset`. Used by the operations (`asset.transform_url`, `asset.srcset`, the preset preview and
// `media.srcset`) and by the delivery route, so the URL a client is given and the URL the origin
// accepts follow one set of rules (`@commerce/media`).
import { ApiError, decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, eq, schema } from '@commerce/db';
import {
  DEFAULT_SRCSET_WIDTHS,
  TransformError,
  type TransformParams,
  needsSignature,
  parseTransform,
  pickSrc,
  presetParams,
  reducedAspect,
  serializeTransform,
  sign,
  signatureInput,
  srcsetEntries,
  transformGeometry,
  transformUrl,
  withDefaults,
} from '@commerce/media';
import { mediaError } from './folders.js';
import { settingsRow } from './assets.js';
import type { MediaDelivery, SigningKey } from './ports.js';
import type { AssetRow } from './present.js';

export type PresetRow = typeof schema.imageTransformPreset.$inferSelect;
export type SettingsRow = typeof schema.mediaSettings.$inferSelect;

export const presetId = (uuid: string): string => encodePublicId('itp', uuid);

/** Maps a grammar error to the API error the spec names for it. */
export function asApiError(error: unknown): unknown {
  if (error instanceof TransformError) {
    return mediaError(error.code, 'transform', { reason: error.message }, 422);
  }
  return error;
}

/** The transform as the caller gave it: `w_800,fit_cover`, or an object of the same keys. */
export function parseTransformInput(
  input: string | Record<string, string | number | boolean> | undefined,
): TransformParams {
  try {
    if (input === undefined) return {};
    if (typeof input === 'string') return parseTransform(input);
    return parseTransform(
      Object.entries(input)
        .map(([key, value]) => `${key}_${String(value)}`)
        .join(',') || '-',
    );
  } catch (error) {
    throw asApiError(error);
  }
}

export async function findPreset(ref: string): Promise<PresetRow | undefined> {
  const uuid = decodePublicId('itp', ref);
  const rows = await db
    .select()
    .from(schema.imageTransformPreset)
    .where(
      uuid === undefined
        ? eq(schema.imageTransformPreset.slug, ref)
        : eq(schema.imageTransformPreset.id, uuid),
    )
    .limit(1);
  return rows[0];
}

export interface ResolvedTransform {
  /** The preset and the URL's own parameters on top of it. */
  preset: PresetRow | undefined;
  /** What the URL carries besides `p`. */
  overrides: TransformParams;
  /** The preset's parameters with the overrides on top: what is rendered. */
  effective: TransformParams;
  /** The path segment: `p_{slug}[,overrides]`, `-` or the ad-hoc parameters. */
  segment: string;
}

/** Combines a preset and the URL's parameters; one place decides what a URL means. */
export function resolveTransform(
  urlParams: TransformParams,
  preset: PresetRow | undefined,
): ResolvedTransform {
  const overrides: TransformParams = { ...urlParams };
  delete overrides.p;
  let effective: TransformParams;
  try {
    effective = preset ? { ...presetParams(preset.params), ...overrides } : overrides;
  } catch (error) {
    throw asApiError(error);
  }
  const extra = serializeTransform(overrides);
  const segment = preset
    ? `p_${preset.slug}${extra === '-' ? '' : `,${extra}`}`
    : serializeTransform(overrides);
  return { preset, overrides, effective, segment };
}

/**
 * The keys that may verify a signature now (§8.5.2): the current one and, until
 * `previous_secret_expires_at`, the one before a rotation.
 */
export function activeKeys(
  delivery: MediaDelivery,
  settings: Pick<
    SettingsRow,
    'signing_secret_ref' | 'previous_signing_secret_ref' | 'previous_secret_expires_at'
  >,
  now: Date,
): { current: SigningKey; previous?: SigningKey } {
  const current = delivery.signingKeys(settings.signing_secret_ref).current;
  const previousRef = settings.previous_signing_secret_ref;
  const expires = settings.previous_secret_expires_at;
  if (previousRef === null || expires === null || expires.getTime() <= now.getTime()) {
    return { current };
  }
  return { current, previous: delivery.signingKeys(previousRef).current };
}

export interface DeliveryContext {
  settings: SettingsRow;
  delivery: MediaDelivery;
}

export async function deliveryContext(delivery: MediaDelivery): Promise<DeliveryContext> {
  return { settings: await settingsRow(), delivery };
}

const EXTENSION: Record<string, string> = {
  jpeg: 'jpg',
  avif: 'avif',
  webp: 'webp',
  png: 'png',
  gif: 'gif',
};

/** Whether the URL for this transform has to be signed under the environment's policy. */
export function requiresSignature(
  settings: SettingsRow,
  resolved: ResolvedTransform,
  sourceWidth: number | undefined,
): boolean {
  return needsSignature({
    mode: settings.signing_mode,
    params: resolved.overrides,
    preset: resolved.preset
      ? {
          allowOverrides: resolved.preset.allow_overrides,
          srcsetWidths: resolved.preset.srcset_widths,
        }
      : null,
    allowedWidths: settings.allowed_widths,
    sourceWidth,
  });
}

/** The public URL of an asset for a resolved transform. */
export function deliveryUrl(
  context: DeliveryContext,
  asset: AssetRow,
  resolved: ResolvedTransform,
  options: { signed: boolean },
): string {
  const { settings, delivery } = context;
  const publicId = encodePublicId('ast', asset.id);
  const segment = resolved.segment === '' ? '-' : resolved.segment;
  const format = resolved.effective.f;
  const extension =
    format && format !== 'auto' && format !== 'original'
      ? (EXTENSION[format] ?? 'jpg')
      : (asset.extension ?? 'jpg');
  const signature = options.signed
    ? sign(
        delivery.signingKeys(settings.signing_secret_ref).current.secret,
        signatureInput({
          token: settings.media_path_token,
          type: 'i',
          assetId: publicId,
          rev: asset.delivery_rev,
          path: segment,
        }),
      )
    : undefined;
  return transformUrl({
    host: delivery.host(),
    token: settings.media_path_token,
    assetId: publicId,
    rev: asset.delivery_rev,
    transform: segment,
    filename: asset.seo_filename,
    extension,
    ...(signature ? { signature } : {}),
  });
}

/** Only raster images are transformable here; other kinds arrive with the slices that own them. */
export function assertTransformable(asset: AssetRow): { width: number; height: number } {
  if (asset.kind !== 'image' || asset.width === null || asset.height === null) {
    throw mediaError('KIND_MISMATCH', 'id');
  }
  if (asset.visibility === 'private') throw mediaError('ASSET_PRIVATE', 'id');
  if (asset.status !== 'ready' || asset.deleted_at !== null) {
    throw new ApiError({ code: 'NOT_FOUND', field: 'id' });
  }
  return { width: asset.width, height: asset.height };
}

export function outputSize(
  asset: AssetRow,
  source: { width: number; height: number },
  effective: TransformParams,
  settings: SettingsRow,
): { width: number; height: number } {
  const focal =
    asset.focal_point_x === null || asset.focal_point_y === null
      ? null
      : { x: Number(asset.focal_point_x), y: Number(asset.focal_point_y) };
  const crop = asset.default_crop;
  const geometry = transformGeometry(source, effective, {
    maxOutputDimension: settings.max_output_dimension,
    focal,
    storedCrop: crop ? [crop.x, crop.y, crop.w, crop.h] : null,
  });
  return { width: geometry.width, height: geometry.height };
}

export function formatHint(
  effective: TransformParams,
  settings: SettingsRow,
): 'auto' | 'avif' | 'webp' | 'jpeg' | 'png' | 'gif' | 'original' {
  return withDefaults(effective, { autoFormat: settings.auto_format }).f ?? 'auto';
}

export interface SrcsetRequest {
  preset: PresetRow | undefined;
  params: TransformParams;
  widths?: readonly number[] | undefined;
  sizes?: string | undefined;
  maxWidth?: number | undefined;
}

export interface SrcsetResult {
  src: string;
  srcset: string;
  sizes: string;
  width: number;
  height: number;
  entries: { url: string; width: number; height: number }[];
}

/** §8.7: the widths, the URL of each (signed when its parameters need it) and the fallback `src`. */
export function buildSrcset(
  context: DeliveryContext,
  asset: AssetRow,
  source: { width: number; height: number },
  request: SrcsetRequest,
): SrcsetResult {
  const { settings } = context;
  const base = request.preset
    ? { ...presetParams(request.preset.params), ...request.params }
    : request.params;
  const entries = srcsetEntries({
    source,
    presetWidths: request.preset?.srcset_widths ?? null,
    ...(request.widths ? { widths: request.widths } : {}),
    ...(request.maxWidth !== undefined ? { maxWidth: request.maxWidth } : {}),
    maxOutputDimension: settings.max_output_dimension,
    allowedWidths:
      settings.allowed_widths.length > 0 ? settings.allowed_widths : DEFAULT_SRCSET_WIDTHS,
    signingMode: settings.signing_mode,
    ...(base.ar ? { aspect: base.ar } : {}),
    base: {
      ...(base.w !== undefined ? { w: base.w } : {}),
      ...(base.h !== undefined ? { h: base.h } : {}),
    },
  });
  // A preset with a fixed height cannot take a new width without bending the picture: those
  // entries leave the preset and carry the ratio instead.
  const flatten = request.preset !== undefined && base.h !== undefined && base.ar === undefined;
  const aspectOf = flatten
    ? reducedAspect(base.w ?? source.width, base.h ?? source.height)
    : undefined;
  const built = entries.map((entry) => {
    const rest: TransformParams = { ...base };
    delete rest.w;
    delete rest.h;
    const own: TransformParams = flatten
      ? { ...rest, w: entry.width, ...(aspectOf ? { ar: aspectOf } : {}) }
      : { ...request.params, ...entry.params };
    const useable = flatten ? undefined : request.preset;
    const resolved = resolveTransform(
      useable ? { p: useable.slug, ...own } : { ...rest, ...own },
      useable,
    );
    const signed = requiresSignature(settings, resolved, source.width);
    return {
      url: deliveryUrl(context, asset, resolved, { signed }),
      width: entry.width,
      height: entry.height,
    };
  });
  const chosen = pickSrc(entries);
  const last = built.at(-1);
  return {
    src: built.find((entry) => entry.width === chosen.width)?.url ?? last?.url ?? '',
    srcset: built.map((entry) => `${entry.url} ${entry.width}w`).join(', '),
    sizes: request.sizes ?? '100vw',
    width: last?.width ?? source.width,
    height: last?.height ?? source.height,
    entries: built,
  };
}
