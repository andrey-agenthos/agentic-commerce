import type { ApiClientOptions } from './client.js';

/** The storage refused or lost a PUT; `status` is 0 when the request never got an answer. */
export class UploadTransferError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Upload failed with HTTP ${String(status)}`);
    this.name = 'UploadTransferError';
    this.status = status;
  }
}

/**
 * Sends file bytes to a pre-signed storage URL from `upload_session.create` or
 * `upload_session.get_part_urls` (F09 §8.1.3, §8.1.5). The URL is the storage's own, so no
 * session headers travel with it; returns the part's ETag (empty when the storage sends none).
 */
export async function putUploadBody(
  options: Pick<ApiClientOptions, 'fetch'>,
  url: string,
  body: Blob,
  init: { headers?: Readonly<Record<string, string>>; signal?: AbortSignal } = {},
): Promise<{ etag: string }> {
  const send = options.fetch ?? fetch;
  const response = await send(url, {
    method: 'PUT',
    body,
    ...(init.headers ? { headers: { ...init.headers } } : {}),
    ...(init.signal ? { signal: init.signal } : {}),
  });
  if (!response.ok) throw new UploadTransferError(response.status);
  return { etag: response.headers.get('etag') ?? '' };
}
