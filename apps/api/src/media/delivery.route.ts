// F09.4 delivery: the public media route (§8.5). An infrastructure route like the health probes,
// not an operation: it serves bytes on the media host, authenticated by the path token and the
// URL signature instead of a credential, and it has to be cacheable by a CDN. `serveDelivery` is
// the whole decision; the controller only maps it to Fastify.
import { decodePublicId } from '@commerce/contracts';
import { db, eq, runCrossEnv, runInScope, schema } from '@commerce/db';
import {
  TransformError,
  type OutputFormat,
  type TransformParams,
  assertAllowed,
  canonicalTransform,
  negotiateFormat,
  paramsHash,
  parseDeliveryPath,
  parseTransform,
  renderImage,
  signatureInput,
  verifySignature,
  withDefaults,
  CONTENT_TYPES,
} from '@commerce/media';
import { findPreset, presetId, resolveTransform } from './delivery.js';
import { findRendition } from './renditions.js';
import type { MediaDependencies } from './ports.js';

export interface DeliveryRequest {
  method: 'GET' | 'HEAD';
  /** The path without the query string, as received (percent-encoding intact). */
  path: string;
  query: Record<string, string | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

export interface DeliveryResponse {
  status: number;
  headers: Record<string, string>;
  body?: Buffer | Uint8Array;
}

const YEAR = 'public, max-age=31536000, immutable';
const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

function failure(
  status: number,
  code: string,
  headers: Record<string, string> = {},
): DeliveryResponse {
  const cache = status === 403 || status >= 500 ? 'no-store' : 'public, max-age=60';
  return {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cache,
      'Access-Control-Allow-Origin': '*',
      ...headers,
    },
    body: Buffer.from(JSON.stringify({ errors: [{ code }] })),
  };
}

// ─── Token to environment ─────────────────────────────────────────────────────────────────

interface TokenTarget {
  environmentId: string;
  organizationId: string;
  expires: number;
}
const TOKEN_TTL_MS = 30_000;
const targets = new Map<string, TokenTarget>();

/** Which environment a media path token belongs to; null when none does. */
export async function resolveToken(token: string, now: number): Promise<TokenTarget | null> {
  const known = targets.get(token);
  if (known && known.expires > now) return known;
  const rows = await runCrossEnv('media_delivery_lookup', () =>
    db
      .select({
        environmentId: schema.mediaSettings.environment_id,
        organizationId: schema.environment.organization_id,
        status: schema.environment.status,
      })
      .from(schema.mediaSettings)
      .innerJoin(schema.environment, eq(schema.environment.id, schema.mediaSettings.environment_id))
      .where(eq(schema.mediaSettings.media_path_token, token))
      .limit(1),
  );
  const row = rows[0];
  if (!row || row.status !== 'active') {
    targets.delete(token);
    return null;
  }
  const target = {
    environmentId: row.environmentId,
    organizationId: row.organizationId,
    expires: now + TOKEN_TTL_MS,
  };
  targets.set(token, target);
  return target;
}

/** For tests and token rotation: forget what the lookup remembered. */
export function forgetTokens(): void {
  targets.clear();
}

// ─── Rendering limits ─────────────────────────────────────────────────────────────────────

/** At most `limit` renders at once; more than `queue` waiting is shed with 503. */
export class RenderGate {
  #active = 0;
  readonly #waiting: (() => void)[] = [];
  constructor(
    private readonly limit = Number(process.env['MEDIA_RENDER_CONCURRENCY'] ?? 4),
    private readonly queue = 64,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T | 'busy'> {
    if (this.#active >= this.limit) {
      if (this.#waiting.length >= this.queue) return 'busy';
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#active += 1;
    }
    try {
      return await fn();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#active -= 1;
    }
  }
}

export function sniffFormat(body: Uint8Array): OutputFormat | null {
  const head = Buffer.from(body.subarray(0, 16));
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpeg';
  if (head.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  if (head.subarray(0, 3).toString('latin1') === 'GIF') return 'gif';
  if (
    head.subarray(0, 4).toString('latin1') === 'RIFF' &&
    head.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') return 'avif';
  return null;
}

// ─── The route ────────────────────────────────────────────────────────────────────────────

export class MediaDeliveryService {
  readonly #gate = new RenderGate();
  readonly #inflight = new Map<
    string,
    Promise<{ body: Uint8Array; hit: boolean } | 'busy' | null>
  >();

  constructor(private readonly deps: MediaDependencies) {}

  async serve(request: DeliveryRequest): Promise<DeliveryResponse> {
    const parsed = parseDeliveryPath(request.path);
    if (!parsed || (parsed.type !== 'i' && parsed.type !== 'o')) return failure(404, 'NOT_FOUND');
    const target = await resolveToken(parsed.token, this.deps.now().getTime());
    if (!target) return failure(404, 'NOT_FOUND');
    return runInScope(
      {
        kind: 'environment',
        organizationId: target.organizationId,
        environmentId: target.environmentId,
      },
      () => this.#serveInScope(request, parsed, target.environmentId),
    );
  }

  async #serveInScope(
    request: DeliveryRequest,
    parsed: NonNullable<ReturnType<typeof parseDeliveryPath>>,
    environmentId: string,
  ): Promise<DeliveryResponse> {
    const settings = (await db.select().from(schema.mediaSettings).limit(1))[0];
    const assetUuid = decodePublicId('ast', parsed.assetId);
    if (!settings || assetUuid === undefined) return failure(404, 'NOT_FOUND');
    const asset = (
      await db.select().from(schema.asset).where(eq(schema.asset.id, assetUuid)).limit(1)
    )[0];
    const surrogate = `env_${environmentId} ast_${parsed.assetId}`;
    if (
      !asset ||
      asset.deleted_at !== null ||
      asset.status !== 'ready' ||
      asset.visibility !== 'public' ||
      asset.current_version_id === null
    ) {
      return failure(404, 'NOT_FOUND', {
        'Surrogate-Key': `ast_${parsed.assetId}`,
        'Cache-Tag': `ast_${parsed.assetId}`,
      });
    }
    if (parsed.rev > asset.delivery_rev) return failure(404, 'NOT_FOUND');
    if (parsed.rev < asset.delivery_rev) {
      // Old links keep working: the same path at the current revision (§8.5.1).
      const location = request.path.replace(
        `/r${String(parsed.rev)}/`,
        `/r${String(asset.delivery_rev)}/`,
      );
      const pairs: [string, string][] = [];
      for (const [key, value] of Object.entries(request.query)) {
        if (value !== undefined) pairs.push([key, value]);
      }
      const query = new URLSearchParams(pairs).toString();
      return {
        status: 301,
        headers: {
          Location: query ? `${location}?${query}` : location,
          'Cache-Control': 'public, max-age=300',
          'Surrogate-Key': `ast_${parsed.assetId}`,
          'Cache-Tag': `ast_${parsed.assetId}`,
        },
      };
    }
    if (settings.license_expiry_action === 'block_delivery' && asset.license_status === 'expired') {
      return failure(451, 'LICENSE_EXPIRED', { 'Surrogate-Key': `ast_${parsed.assetId}` });
    }
    const version = (
      await db
        .select()
        .from(schema.assetVersion)
        .where(eq(schema.assetVersion.id, asset.current_version_id))
        .limit(1)
    )[0];
    if (!version) return failure(404, 'NOT_FOUND');

    const keys = this.deps.delivery.signingKeys(settings.signing_secret_ref);
    const secrets = [keys.current.secret, ...(keys.previous ? [keys.previous.secret] : [])];
    const signed = verifySignature(
      secrets,
      signatureInput({
        token: parsed.token,
        type: parsed.type,
        assetId: parsed.assetId,
        rev: parsed.rev,
        path:
          parsed.type === 'i' ? parsed.rest : `${parsed.filename ?? ''}.${parsed.extension ?? ''}`,
      }),
      request.query['s'],
    );

    const common: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Timing-Allow-Origin': '*',
      'X-Asset-Id': parsed.assetId,
    };

    if (parsed.type === 'o') {
      if (!signed && settings.signing_mode === 'required')
        return failure(403, 'SIGNATURE_REQUIRED');
      const original = await this.deps.storage.get(version.storage_key);
      if (!original) return failure(404, 'NOT_FOUND');
      const svg = version.mime_type === 'image/svg+xml';
      return this.#respond(request, original, {
        ...common,
        'Content-Type': version.mime_type,
        'Cache-Control': YEAR,
        ETag: `"${version.checksum_sha256.slice(0, 16)}-o"`,
        'Surrogate-Key': surrogate,
        'Cache-Tag': surrogate.replaceAll(' ', ','),
        ...(svg
          ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }
          : {}),
      });
    }

    let urlParams: TransformParams;
    try {
      urlParams = parseTransform(parsed.rest);
    } catch (error) {
      if (error instanceof TransformError) return failure(400, error.code);
      throw error;
    }
    const preset = urlParams.p === undefined ? undefined : await findPreset(urlParams.p);
    if (urlParams.p !== undefined && !preset) {
      return failure(404, 'NOT_FOUND', { 'Surrogate-Key': `ast_${parsed.assetId}` });
    }
    let resolved: ReturnType<typeof resolveTransform>;
    try {
      resolved = resolveTransform(urlParams, preset);
      assertAllowed({
        signatureValid: signed,
        mode: settings.signing_mode,
        params: resolved.overrides,
        preset: preset
          ? { allowOverrides: preset.allow_overrides, srcsetWidths: preset.srcset_widths }
          : null,
        allowedWidths: settings.allowed_widths,
        sourceWidth: asset.width ?? undefined,
      });
    } catch (error) {
      if (error instanceof TransformError) {
        return failure(error.code === 'SIGNATURE_REQUIRED' ? 403 : 400, error.code);
      }
      // `resolveTransform` wraps grammar errors in an ApiError the route does not speak.
      return failure(400, 'TRANSFORM_PARAM_INVALID');
    }

    const params = withDefaults(resolved.effective, { autoFormat: settings.auto_format });
    const accept = one(request.headers['accept']);
    const requested = params.f ?? 'auto';
    const automatic = requested === 'auto';
    let bucket: OutputFormat;
    if (requested === 'auto') {
      bucket = negotiateFormat(
        accept,
        { isAnimated: asset.is_animated ?? false, hasAlpha: asset.has_alpha ?? false },
        params.anim === undefined ? {} : { anim: params.anim },
      );
    } else if (requested === 'original') {
      bucket = formatOfMime(version.mime_type);
    } else {
      bucket = requested;
    }
    const hash = paramsHash(
      canonicalTransform(resolved.effective, { autoFormat: settings.auto_format }),
      parsed.assetId,
      version.id,
      asset.delivery_rev,
    );
    const etag = `"${hash}-${bucket}"`;
    const tags = [
      `env_${environmentId}`,
      `ast_${parsed.assetId}`,
      ...(preset ? [presetId(preset.id)] : []),
    ];
    const headers: Record<string, string> = {
      ...common,
      'Cache-Control': YEAR,
      ETag: etag,
      'Surrogate-Key': tags.join(' '),
      'Cache-Tag': tags.join(','),
      ...(automatic ? { Vary: 'Accept' } : {}),
    };
    if (one(request.headers['if-none-match'])?.split(/,\s*/).includes(etag)) {
      return { status: 304, headers };
    }

    const cacheKey = `env/${environmentId}/tcache/${version.id}/${hash}-${bucket}`;
    const made = await this.#renderOnce(cacheKey, async () => {
      // A pre-generated rendition of exactly this request (§8.2 step 12) needs no render.
      const stored =
        preset && Object.keys(resolved.overrides).length === 0
          ? await findRendition({
              versionId: version.id,
              presetId: preset.id,
              paramsHash: hash,
              format: bucket,
            })
          : null;
      const pregenerated = stored === null ? null : await this.deps.storage.get(stored);
      if (pregenerated) return pregenerated;
      const source = await this.deps.storage.get(version.storage_key);
      if (!source) return null;
      const focal =
        asset.focal_point_x === null || asset.focal_point_y === null
          ? null
          : { x: Number(asset.focal_point_x), y: Number(asset.focal_point_y) };
      const crop = asset.default_crop;
      const rendered = await renderImage(source, {
        params: resolved.effective,
        bucket,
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
      return rendered.body;
    });
    if (made === 'busy') return failure(503, 'BUSY', { 'Retry-After': '1' });
    if (made === null) return failure(404, 'NOT_FOUND');
    const format = sniffFormat(made.body) ?? bucket;
    return this.#respond(request, made.body, {
      ...headers,
      'Content-Type': CONTENT_TYPES[format],
      'X-Cache': made.hit ? 'HIT' : 'MISS',
      ...(bucket === 'avif' && format === 'webp' ? { 'X-Format-Fallback': 'avif-too-large' } : {}),
      ...(params.dl === 1
        ? {
            'Content-Disposition': `attachment; filename="${asset.seo_filename}.${format === 'jpeg' ? 'jpg' : format}"`,
          }
        : {}),
    });
  }

  /** The stored output for `key`, else one render shared by every request that asks meanwhile. */
  #renderOnce(
    key: string,
    render: () => Promise<Uint8Array | null>,
  ): Promise<{ body: Uint8Array; hit: boolean } | 'busy' | null> {
    const running = this.#inflight.get(key);
    if (running) return running;
    const work = (async () => {
      const cached = await this.deps.storage.get(key);
      if (cached) return { body: cached, hit: true };
      const out = await this.#gate.run(render);
      if (out === 'busy' || out === null) return out;
      await this.deps.storage
        .put(key, out, CONTENT_TYPES[sniffFormat(out) ?? 'jpeg'])
        .catch(() => undefined);
      return { body: out, hit: false };
    })().finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, work);
    return work;
  }

  #respond(
    request: DeliveryRequest,
    body: Uint8Array,
    headers: Record<string, string>,
  ): DeliveryResponse {
    const out = { ...headers, 'Content-Length': String(body.length) };
    return request.method === 'HEAD'
      ? { status: 200, headers: out }
      : { status: 200, headers: out, body };
  }
}

function formatOfMime(mime: string): OutputFormat {
  switch (mime) {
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
