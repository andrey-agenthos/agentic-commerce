// Delivery URLs (F09 §8.5): path format, HMAC signatures, the unsigned-request policy and the
// responsive `srcset` helper (§8.7). Pure, like `transform.ts`.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { SIGNED_ONLY_KEYS, TransformError, type TransformParams } from './transform.js';

export type SigningMode = 'off' | 'presets_unsigned' | 'required';
export type DeliveryType = 'i' | 'o' | 'v' | 'x';

// ─── Signatures (§8.5.2) ──────────────────────────────────────────────────────────────────

export interface SignatureInput {
  token: string;
  type: DeliveryType;
  assetId: string;
  rev: number;
  /** The transform segment, or the rendition path. */
  path: string;
  /** Private URLs: expiry (unix seconds), key id and the attachment flag. */
  private?: { exp: number; kid: string; dl?: boolean };
}

export function signatureInput(input: SignatureInput): string {
  const base = `/${input.token}/${input.type}/${input.assetId}/r${input.rev}/${input.path}`;
  if (!input.private) return base;
  return `${base}?exp=${input.private.exp}&kid=${input.private.kid}${input.private.dl ? '&dl=1' : ''}`;
}

/** `base64url(HMAC_SHA256(secret, input))[0:22]`: 132 bits. */
export function sign(secret: string | Uint8Array, input: string): string {
  return createHmac('sha256', secret).update(input).digest('base64url').slice(0, 22);
}

/** Constant-time check against the current key and, during rotation, the previous one. */
export function verifySignature(
  secrets: readonly (string | Uint8Array)[],
  input: string,
  signature: string | undefined,
): boolean {
  if (!signature || signature.length !== 22) return false;
  const given = Buffer.from(signature);
  let ok = false;
  for (const secret of secrets) {
    const expected = Buffer.from(sign(secret, input));
    // Evaluate every key: the time taken does not tell which one matched.
    if (expected.length === given.length && timingSafeEqual(expected, given)) ok = true;
  }
  return ok;
}

// ─── Paths (§8.5.1) ───────────────────────────────────────────────────────────────────────

export interface TransformUrlInput {
  /** The media host (`media.example.com`), or a full origin in local development. */
  host: string;
  token: string;
  assetId: string;
  rev: number;
  /** A transform segment, `-` or `p_{slug}[,overrides]`. */
  transform: string;
  filename: string;
  extension: string;
  signature?: string;
}

/**
 * The origin of the media host: a bare host is served over HTTPS; a full origin
 * (`http://localhost:4100`, local development without TLS) is kept as given.
 */
export function mediaOrigin(host: string): string {
  return /^https?:\/\//.test(host) ? host.replace(/\/+$/, '') : `https://${host}`;
}

export function transformUrl(input: TransformUrlInput): string {
  const path = `/${input.token}/i/${input.assetId}/r${input.rev}/${input.transform}/${input.filename}.${input.extension}`;
  return `${mediaOrigin(input.host)}${path}${input.signature ? `?s=${input.signature}` : ''}`;
}

export interface ParsedDeliveryPath {
  token: string;
  type: DeliveryType;
  assetId: string;
  rev: number;
  /** `i`: the transform segment. `o`/`v`/`x`: the remainder of the path. */
  rest: string;
  /** `i` and `o`: the SEO filename without its extension, and the extension. */
  filename?: string;
  extension?: string;
}

/** Splits `/{token}/{type}/{asset}/r{rev}/…`; null when the path is not a delivery path. */
export function parseDeliveryPath(pathname: string): ParsedDeliveryPath | null {
  const m = /^\/([0-9A-Za-z]{10})\/([iovx])\/([a-z]{2,4}_[0-9A-Za-z]+)\/r(\d+)\/(.+)$/.exec(
    pathname,
  );
  const [, token, kind, assetId, rev, rest] = m ?? [];
  if (!token || !kind || !assetId || !rev || !rest) return null;
  const type = kind as DeliveryType;
  const parsed: ParsedDeliveryPath = { token, type, assetId, rev: Number(rev), rest };
  const name = type === 'i' ? rest.slice(rest.indexOf('/') + 1) : rest;
  if (type === 'i') {
    const slash = rest.indexOf('/');
    if (slash < 1) return null;
    parsed.rest = rest.slice(0, slash);
  }
  if (type === 'i' || type === 'o') {
    const dot = name.lastIndexOf('.');
    parsed.filename = dot > 0 ? name.slice(0, dot) : name;
    parsed.extension = dot > 0 ? name.slice(dot + 1) : '';
  }
  return parsed;
}

// ─── Unsigned policy (§8.5.3) ─────────────────────────────────────────────────────────────

/** Aspect ratios an unsigned ad-hoc transform may ask for. */
export const UNSIGNED_ASPECTS = ['1:1', '4:5', '3:4', '2:3', '16:9', '9:16', '16:7', '21:9', '3:2'];
const UNSIGNED_DPRS = [1, 1.5, 2, 3];
const NAMED_GRAVITIES = [
  'focal',
  'auto',
  'center',
  'north',
  'south',
  'east',
  'west',
  'northeast',
  'northwest',
  'southeast',
  'southwest',
  'face',
];

export interface UnsignedPolicyInput {
  mode: SigningMode;
  /** The parameters of the URL itself, preset excluded (its params come from the preset). */
  params: TransformParams;
  /** The preset the URL names, if any. */
  preset?:
    | { allowOverrides: readonly string[]; srcsetWidths?: readonly number[] | null }
    | null
    | undefined;
  allowedWidths: readonly number[];
  /** The source's own width: a request for exactly it is the srcset's "intrinsic size" entry. */
  sourceWidth?: number | undefined;
}

export type UnsignedVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Whether a request without a valid signature may be served. `off` allows all but the signed-only
 * keys; `required` allows nothing; `presets_unsigned` allows the no-op, presets with the
 * overrides they list, and ad-hoc transforms inside the allowed widths and ratios.
 */
export function unsignedVerdict(input: UnsignedPolicyInput): UnsignedVerdict {
  const { params, mode } = input;
  const keys = Object.keys(params).filter((k) => k !== 'p');
  for (const key of SIGNED_ONLY_KEYS) {
    if (keys.includes(key)) return { ok: false, reason: `${key} needs a signed URL` };
  }
  if (mode === 'required') return { ok: false, reason: 'every URL must be signed' };
  if (mode === 'off') return { ok: true };
  if (keys.length === 0) return { ok: true };
  const preset = input.preset;
  if (preset) {
    for (const key of keys) {
      if (key === 'w' && widthAllowedByPreset(params.w, preset.srcsetWidths, input.sourceWidth)) {
        continue;
      }
      if (!preset.allowOverrides.includes(key)) {
        return { ok: false, reason: `${key} is not an override of the preset` };
      }
      if (key === 'dpr' && !dprAllowed(params.dpr)) {
        return { ok: false, reason: 'dpr is not allowed unsigned' };
      }
    }
    return { ok: true };
  }
  return adHocVerdict(params, keys, new Set(input.allowedWidths));
}

const dprAllowed = (dpr: number | undefined): boolean =>
  dpr === undefined || UNSIGNED_DPRS.includes(dpr);

const AD_HOC_KEYS = ['w', 'h', 'ar', 'g', 'q', 'dpr', 'fit', 'f'];

/** The keys an unsigned request without a preset may carry, each inside its allowed values. */
function adHocVerdict(
  params: TransformParams,
  keys: readonly string[],
  widths: ReadonlySet<number>,
): UnsignedVerdict {
  const { w, h, ar, g, q, dpr } = params;
  const stray = keys.find((key) => !AD_HOC_KEYS.includes(key));
  if (stray) return { ok: false, reason: `${stray} needs a signed URL` };
  if (w !== undefined && !widths.has(w)) return { ok: false, reason: 'w is not an allowed width' };
  // A height that follows from the ratio is free; a lone one is a width of its own.
  if (h !== undefined && !ar && !widths.has(h)) {
    return { ok: false, reason: 'h is not an allowed size' };
  }
  if (ar && !UNSIGNED_ASPECTS.includes(ar.join(':'))) {
    return { ok: false, reason: 'ar is not an allowed ratio' };
  }
  if (g !== undefined && !NAMED_GRAVITIES.includes(g)) {
    return { ok: false, reason: 'g must be a named gravity' };
  }
  if (typeof q === 'number') return { ok: false, reason: 'q must be auto, auto_low or auto_high' };
  if (!dprAllowed(dpr)) return { ok: false, reason: 'dpr is not allowed unsigned' };
  return { ok: true };
}

/**
 * A preset names its own `srcset_widths`, and the picture's intrinsic width is the one more entry
 * the helper appends (§8.7): both may be asked of that preset without a signature. (§8.5.3 as
 * written would snap them to `allowed_widths` and make AC-F09-28's `1200` impossible.)
 */
function widthAllowedByPreset(
  w: number | undefined,
  srcsetWidths: readonly number[] | null | undefined,
  sourceWidth: number | undefined,
): boolean {
  return w !== undefined && ((srcsetWidths ?? []).includes(w) || w === sourceWidth);
}

/** Throws `SIGNATURE_REQUIRED` unless the request is signed or the policy lets it through. */
export function assertAllowed(input: UnsignedPolicyInput & { signatureValid: boolean }): void {
  if (input.signatureValid) return;
  const verdict = unsignedVerdict(input);
  if (!verdict.ok) throw new TransformError('SIGNATURE_REQUIRED', verdict.reason);
}

/** Whether a URL for these parameters has to carry a signature (what `media.srcset` signs). */
export function needsSignature(
  input: Omit<UnsignedPolicyInput, 'allowedWidths'> & { allowedWidths: readonly number[] },
): boolean {
  return !unsignedVerdict(input).ok;
}

// ─── srcset (§8.7) ────────────────────────────────────────────────────────────────────────

export const DEFAULT_SRCSET_WIDTHS = [320, 480, 640, 768, 960, 1280, 1600, 1920, 2560];
export const DENSITIES = [1, 1.5, 2, 3];

export interface SrcsetOptions {
  /** The intrinsic size (for video, 3D and documents: the poster's or preview's). */
  source: { width: number; height: number };
  /** The preset's `srcset_widths`, when the URL names a preset. */
  presetWidths?: readonly number[] | null;
  /** Widths the caller asks for. */
  widths?: readonly number[];
  maxWidth?: number;
  maxOutputDimension: number;
  allowedWidths: readonly number[];
  signingMode: SigningMode;
  /** The base's own `ar`, else its `w:h`, else the source's. */
  aspect?: [number, number];
  /** The base's own `w` and `h`, which give the ratio when `aspect` is absent. */
  base?: { w?: number; h?: number };
}

export interface SrcsetEntry {
  width: number;
  height: number;
  /** The transform of this entry, to merge into the base parameters. */
  params: { w: number; ar?: [number, number] };
}

const ceilToAllowed = (w: number, allowed: readonly number[]): number =>
  [...allowed].sort((a, b) => a - b).find((a) => a >= w) ?? w;

/**
 * The widths and heights of a `srcset`. Widths from a preset are used as the preset states them;
 * any others snap up to `allowed_widths` unless every URL is signed anyway. The widths stop at the
 * source's own, which is appended when the list does not reach it.
 */
export function srcsetEntries(options: SrcsetOptions): SrcsetEntry[] {
  const limit = Math.min(
    options.source.width,
    options.maxWidth ?? Infinity,
    options.maxOutputDimension,
  );
  const snap = options.signingMode !== 'required';
  const asked = options.widths ?? options.presetWidths ?? DEFAULT_SRCSET_WIDTHS;
  const fromPreset = options.widths === undefined && !!options.presetWidths;
  let widths = [
    ...new Set(
      asked.map((w) => (snap && !fromPreset ? ceilToAllowed(w, options.allowedWidths) : w)),
    ),
  ]
    .sort((a, b) => a - b)
    .filter((w) => w <= limit);
  if ((widths.at(-1) ?? 0) < limit) widths = [...widths, limit];
  // An explicit ratio goes into every URL; otherwise the server derives it from the source.
  const explicit =
    options.aspect ??
    (options.base?.w && options.base.h ? reducedAspect(options.base.w, options.base.h) : undefined);
  const aspect = explicit ?? [options.source.width, options.source.height];
  return widths.map((width) => ({
    width,
    height: Math.max(1, Math.floor((width * aspect[1]) / aspect[0] + 0.5)),
    params: explicit ? { w: width, ar: explicit } : { w: width },
  }));
}

/** The entry closest to 960 px (the one a browser without `srcset` support loads). */
export function pickSrc(entries: readonly SrcsetEntry[]): SrcsetEntry {
  return entries.reduce((best, e) =>
    Math.abs(e.width - 960) < Math.abs(best.width - 960) ? e : best,
  );
}

/** `ar` as the canonical parameter: the reduced ratio keeps URLs of equal shapes equal. */
export function reducedAspect(w: number, h: number): [number, number] {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const d = gcd(w, h);
  return [w / d, h / d];
}
