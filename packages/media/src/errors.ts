/** A terminal failure of one pipeline step; `code` is the asset's `failure_code` (§13). */
export type MediaFailureCode =
  | 'IMAGE_TOO_LARGE'
  | 'IMAGE_DECODE_ERROR'
  | 'IMAGE_FORMAT_UNSUPPORTED'
  | 'SVG_INVALID'
  | 'SVG_TOO_LARGE';

export class MediaProcessingError extends Error {
  constructor(
    readonly code: MediaFailureCode,
    message: string,
  ) {
    super(message);
    this.name = 'MediaProcessingError';
  }
}
