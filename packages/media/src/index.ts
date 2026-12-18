// Pure media processing shared by the api and the worker (F09.3). No database, no network, no
// object store: bytes in, facts and cleaned bytes out.
export { analyzeImage, type AnalyzeOptions, type ImageAnalysis } from './analyze.js';
export { dominantColors, type DominantColor } from './colors.js';
export { MediaProcessingError, type MediaFailureCode } from './errors.js';
export { hasGps, parseExif, retainExif, zeroGps, type ExifSummary } from './exif.js';
export { forbiddenFile, type ForbiddenFile } from './forbidden.js';
export { jpegExif, jpegHasGps, stripJpegGps, stripJpegMetadata } from './jpeg.js';
export { extensionOf, looksLikeText, sniffFile, type Sniffed } from './sniff.js';
export { prepareOriginal, type StripOptions } from './strip.js';
export { MAX_SVG_BYTES, sanitizeSvg } from './svg.js';
export {
  DEFAULT_SRCSET_WIDTHS,
  DENSITIES,
  UNSIGNED_ASPECTS,
  assertAllowed,
  needsSignature,
  parseDeliveryPath,
  pickSrc,
  reducedAspect,
  sign,
  signatureInput,
  srcsetEntries,
  mediaOrigin,
  transformUrl,
  unsignedVerdict,
  verifySignature,
  type DeliveryType,
  type ParsedDeliveryPath,
  type SignatureInput,
  type SigningMode,
  type SrcsetEntry,
  type SrcsetOptions,
  type TransformUrlInput,
  type UnsignedPolicyInput,
  type UnsignedVerdict,
} from './delivery.js';
export {
  AVIF_MAX_PIXELS,
  MAX_OUTPUT_PIXELS,
  SIGNED_ONLY_KEYS,
  TransformError,
  acceptedImageTypes,
  canonicalTransform,
  negotiateFormat,
  paramsHash,
  parseTransform,
  resolveFormat,
  resolveGravity,
  resolveQuality,
  serializeTransform,
  transformGeometry,
  withDefaults,
  type CanonicalOptions,
  type Crop,
  type Focal,
  type Format,
  type FormatSource,
  type Geometry,
  type GeometryOptions,
  type OutputFormat,
  type Quality,
  type Size,
  type TransformErrorCode,
  type TransformParams,
} from './transform.js';
export {
  SYSTEM_PRESETS,
  presetParams,
  presetParamsHash,
  type PresetParamsJson,
  type SystemPreset,
} from './presets.js';
export { CONTENT_TYPES, renderImage, type RenderOptions, type Rendered } from './render.js';
