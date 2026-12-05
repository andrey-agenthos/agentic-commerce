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
