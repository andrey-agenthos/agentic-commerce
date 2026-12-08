import type { Asset, MediaSettings } from '@commerce/contracts';

export type UploadKind = Exclude<Asset['kind'], 'external_video' | 'spin_360'>;

/** §8.1.1 by the browser's MIME type; the server sniffs the bytes and decides for real. */
export function kindOfFile(file: { type: string; name: string }): UploadKind {
  const type = file.type.toLowerCase();
  const extension = file.name.toLowerCase().split('.').pop() ?? '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type.startsWith('model/') || ['glb', 'gltf', 'usdz'].includes(extension)) return 'model_3d';
  if (
    type === 'application/pdf' ||
    type.startsWith('text/') ||
    type.startsWith('application/vnd.openxmlformats-officedocument') ||
    ['application/msword', 'application/vnd.ms-excel', 'application/epub+zip'].includes(type)
  ) {
    return 'document';
  }
  return 'other';
}

export type PrecheckProblem =
  { code: 'EMPTY' } | { code: 'TYPE' } | { code: 'TOO_LARGE'; kind: UploadKind; max: number };

function mimeAllowed(type: string, allowed: readonly string[]): boolean {
  return allowed.some((pattern) =>
    pattern.endsWith('*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type,
  );
}

/** The per-file check of the upload modal (§12.3): size by kind and the allowed types. */
export function precheckFile(
  file: { type: string; name: string; size: number },
  settings: Pick<MediaSettings, 'allowed_mime_types' | 'max_bytes'> | undefined,
): PrecheckProblem | null {
  if (file.size === 0) return { code: 'EMPTY' };
  if (!settings) return null;
  const kind = kindOfFile(file);
  const allowed = settings.allowed_mime_types[kind];
  if (file.type !== '' && allowed && allowed.length > 0 && !mimeAllowed(file.type, allowed)) {
    // A type the browser does not know (`""`) is left to the server's sniffing.
    return { code: 'TYPE' };
  }
  const max = settings.max_bytes[kind];
  if (max !== undefined && file.size > max) return { code: 'TOO_LARGE', kind, max };
  return null;
}
