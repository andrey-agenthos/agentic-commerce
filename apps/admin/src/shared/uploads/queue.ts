import {
  ApiRequestError,
  callOperation,
  putUploadBody,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  MAX_DIRECT_UPLOAD_BYTES,
  assetDelete,
  assetGet,
  uploadSessionCancel,
  uploadSessionComplete,
  uploadSessionCreate,
  uploadSessionGetPartUrls,
  uploadSessionReportParts,
  type Asset,
} from '@commerce/contracts';

/** One row of the upload queue panel (F09 §12.3). */
export type UploadState =
  | 'queued'
  | 'hashing'
  | 'uploading'
  | 'paused'
  | 'processing'
  | 'duplicate'
  | 'ready'
  | 'failed'
  | 'canceled';

export type UploadItem = {
  readonly id: string;
  readonly name: string;
  readonly bytes: number;
  readonly state: UploadState;
  /** 0–1 of the bytes sent. */
  readonly progress: number;
  readonly multipart: boolean;
  readonly sessionId: string | null;
  readonly assetId: string | null;
  /** The existing asset with the same checksum (`dedupe_mode` warn or reuse). */
  readonly duplicateOf: string | null;
  /** The API error code or `TRANSFER` when the storage refused the bytes. */
  readonly error: string | null;
  /** Milliseconds since the bytes started moving, for speed and ETA. */
  readonly startedAt: number | null;
  /** When `progress` last moved. */
  readonly progressAt: number | null;
};

export type UploadOptions = {
  folderId?: string | undefined;
  visibility?: 'public' | 'private' | undefined;
  tags?: readonly string[] | undefined;
  /** The environment's `dedupe_mode`; anything but `off` sends the SHA-256 when it is cheap. */
  dedupe?: 'off' | 'warn' | 'reuse' | undefined;
  /** Replace the file of this asset instead of creating one (§12.3 "Replace file", F09.6). */
  replaceAssetId?: string | undefined;
  changeNote?: string | undefined;
};

export type UploadQueueDeps = {
  api: ApiClientOptions;
  now?: () => number;
  /** How often a processing asset is read again (§12.2: 3 s). */
  pollMs?: number;
  /** An upload reached a final state; the library refreshes its lists. */
  onSettled?: (item: UploadItem) => void;
  sha256?: (file: Blob) => Promise<string | undefined>;
};

/** §12.3: four files at a time, four parts per multipart file. */
export const FILE_CONCURRENCY = 4;
export const PART_CONCURRENCY = 4;
/** §12.3: the client hashes files up to 500 MB before the upload. */
export const MAX_HASH_BYTES = 500 * 1024 * 1024;
const MAX_POLLS = 400;

const ACTIVE: ReadonlySet<UploadState> = new Set(['queued', 'hashing', 'uploading']);
const FINAL: ReadonlySet<UploadState> = new Set(['ready', 'failed', 'canceled']);

export async function sha256Hex(file: Blob): Promise<string | undefined> {
  try {
    const subtle = globalThis.crypto.subtle;
    const digest = await subtle.digest('SHA-256', await file.arrayBuffer());
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    // Hashing is an optimisation (dedupe before the bytes move); the server hashes again anyway.
    return undefined;
  }
}

type Job = {
  file: File;
  options: UploadOptions;
  abort: AbortController | null;
  /** Parts already stored (multipart), so a resume sends only the rest. */
  parts: Map<number, string>;
  partSize: number;
  partCount: number;
  sentBytes: number;
};

let counter = 0;

/**
 * The upload queue of the dashboard: a plain external store (read with `useSyncExternalStore`), so
 * uploads keep running while the user moves between screens. It talks to the upload session
 * operations of F09.2 and PUTs the bytes to the storage URLs they return.
 */
export class UploadQueue {
  #items: UploadItem[] = [];
  #jobs = new Map<string, Job>();
  #listeners = new Set<() => void>();
  #deps: UploadQueueDeps;

  constructor(deps: UploadQueueDeps) {
    this.#deps = deps;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly UploadItem[] => this.#items;

  /** True while bytes still have to move (the browser warns before closing). */
  get pending(): boolean {
    return this.#items.some((item) => ACTIVE.has(item.state) || item.state === 'paused');
  }

  add(files: readonly File[], options: UploadOptions = {}): string[] {
    const ids = files.map((file) => {
      counter += 1;
      const id = `up_${String(counter)}`;
      this.#jobs.set(id, {
        file,
        options,
        abort: null,
        parts: new Map(),
        partSize: 0,
        partCount: 0,
        sentBytes: 0,
      });
      this.#items = [
        ...this.#items,
        {
          id,
          name: file.name,
          bytes: file.size,
          state: 'queued',
          progress: 0,
          multipart: file.size > MAX_DIRECT_UPLOAD_BYTES,
          sessionId: null,
          assetId: null,
          duplicateOf: null,
          error: null,
          startedAt: null,
          progressAt: null,
        },
      ];
      return id;
    });
    this.#emit();
    this.#pump();
    return ids;
  }

  item(id: string): UploadItem | undefined {
    return this.#items.find((item) => item.id === id);
  }

  /** Pauses a multipart upload between parts; the parts stored so far are kept. */
  pause(id: string): void {
    const item = this.item(id);
    if (!item?.multipart || item.state !== 'uploading') return;
    this.#patch(id, { state: 'paused' });
    this.#jobs.get(id)?.abort?.abort();
    this.#pump();
  }

  resume(id: string): void {
    if (this.item(id)?.state !== 'paused') return;
    this.#patch(id, { state: 'queued' });
    this.#pump();
  }

  async cancel(id: string): Promise<void> {
    const item = this.item(id);
    if (!item || FINAL.has(item.state) || item.state === 'processing') return;
    this.#jobs.get(id)?.abort?.abort();
    this.#patch(id, { state: 'canceled' });
    if (item.sessionId !== null) {
      await callOperation(this.#deps.api, uploadSessionCancel, { id: item.sessionId }).catch(
        () => undefined,
      );
    }
    this.#settle(id);
    this.#pump();
  }

  /** A failed upload starts again with a new session (§9.3: only imports retry their session). */
  retry(id: string): void {
    const item = this.item(id);
    const job = this.#jobs.get(id);
    if (item?.state !== 'failed' || !job) return;
    job.parts.clear();
    job.sentBytes = 0;
    this.#patch(id, {
      state: 'queued',
      progress: 0,
      error: null,
      sessionId: null,
      assetId: null,
      startedAt: null,
      progressAt: null,
    });
    this.#pump();
  }

  /** Duplicate found: drop the new copy and keep the existing asset (§12.3 "Use existing"). */
  async useExisting(id: string): Promise<void> {
    const item = this.item(id);
    if (item?.state !== 'duplicate' || item.duplicateOf === null) return;
    if (item.assetId !== null) {
      await callOperation(this.#deps.api, assetDelete, { id: item.assetId }).catch(() => undefined);
    }
    this.#patch(id, { state: 'ready', assetId: item.duplicateOf });
    this.#settle(id);
  }

  /** Duplicate found: keep the new copy as its own asset (§12.3 "Upload anyway"). */
  keepBoth(id: string): void {
    if (this.item(id)?.state !== 'duplicate') return;
    this.#patch(id, { state: 'processing' });
    void this.#watch(id);
  }

  /** Removes finished rows from the panel. */
  clearFinished(): void {
    this.#items = this.#items.filter((item) => !FINAL.has(item.state));
    for (const id of [...this.#jobs.keys()]) {
      if (!this.#items.some((item) => item.id === id)) this.#jobs.delete(id);
    }
    this.#emit();
  }

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }

  #patch(id: string, patch: Partial<UploadItem>): void {
    this.#items = this.#items.map((item) => (item.id === id ? { ...item, ...patch } : item));
    this.#emit();
  }

  #settle(id: string): void {
    const item = this.item(id);
    if (item) this.#deps.onSettled?.(item);
  }

  #pump(): void {
    const running = this.#items.filter(
      (item) => item.state === 'uploading' || item.state === 'hashing',
    ).length;
    const free = FILE_CONCURRENCY - running;
    const next = this.#items.filter((item) => item.state === 'queued').slice(0, free);
    for (const item of next) void this.#run(item.id);
  }

  async #run(id: string): Promise<void> {
    const job = this.#jobs.get(id);
    if (!job) return;
    try {
      if (this.item(id)?.sessionId === null) await this.#start(id, job);
      const current = this.item(id);
      if (current?.state !== 'uploading') return;
      if (current.multipart) await this.#sendParts(id, job);
      if (this.item(id)?.state !== 'uploading') return;
      await this.#complete(id, job);
    } catch (error) {
      const state = this.item(id)?.state;
      // A pause or cancel aborted the request; that is not a failure.
      if (state === 'paused' || state === 'canceled') return;
      this.#patch(id, {
        state: 'failed',
        error: error instanceof ApiRequestError ? (error.code ?? 'INTERNAL') : 'TRANSFER',
      });
      this.#settle(id);
    } finally {
      this.#pump();
    }
  }

  async #start(id: string, job: Job): Promise<void> {
    const { file, options } = job;
    const item = this.item(id);
    if (!item) return;
    let checksum: string | undefined;
    if ((options.dedupe ?? 'off') !== 'off' && file.size <= MAX_HASH_BYTES) {
      this.#patch(id, { state: 'hashing' });
      checksum = await (this.#deps.sha256 ?? sha256Hex)(file);
    }
    this.#patch(id, { state: 'uploading', startedAt: this.#now() });
    const created = await callOperation(this.#deps.api, uploadSessionCreate, {
      flow: item.multipart ? 'multipart' : 'direct',
      filename: file.name,
      declared_bytes: Math.max(1, file.size),
      declared_mime_type: file.type === '' ? 'application/octet-stream' : file.type,
      ...(checksum === undefined ? {} : { declared_checksum_sha256: checksum }),
      ...(options.folderId === undefined ? {} : { target_folder_id: options.folderId }),
      ...(options.visibility === undefined ? {} : { visibility: options.visibility }),
      ...(options.replaceAssetId === undefined ? {} : { replace_asset_id: options.replaceAssetId }),
      ...(options.changeNote === undefined || options.changeNote === ''
        ? {}
        : { change_note: options.changeNote }),
      ...(options.tags && options.tags.length > 0
        ? { asset_defaults: { tags: [...options.tags] } }
        : {}),
    });
    this.#patch(id, {
      sessionId: created.session.id,
      assetId: created.asset_id ?? options.replaceAssetId ?? null,
    });
    const upload = created.upload;
    if (upload.mode === 'none') {
      // Reused duplicate (`dedupe_mode=reuse`): nothing to send.
      this.#patch(id, {
        state: 'ready',
        progress: 1,
        assetId: created.session.dedupe_result?.duplicate_of ?? created.asset_id,
        duplicateOf: created.session.dedupe_result?.duplicate_of ?? null,
      });
      this.#settle(id);
      return;
    }
    if (upload.mode === 'direct') {
      job.abort = new AbortController();
      await putUploadBody(this.#deps.api, upload.url, file, {
        headers: upload.headers,
        signal: job.abort.signal,
      });
      job.sentBytes = file.size;
      this.#patch(id, { progress: 1, progressAt: this.#now() });
      return;
    }
    job.partSize = upload.part_size;
    job.partCount = upload.part_count;
  }

  async #sendParts(id: string, job: Job): Promise<void> {
    const item = this.item(id);
    if (!item?.sessionId) return;
    const sessionId = item.sessionId;
    const missing = Array.from({ length: job.partCount }, (_, index) => index + 1).filter(
      (n) => !job.parts.has(n),
    );
    job.abort = new AbortController();
    const signal = job.abort.signal;
    for (let offset = 0; offset < missing.length; offset += 100) {
      const batch = missing.slice(offset, offset + 100);
      const urls = await callOperation(this.#deps.api, uploadSessionGetPartUrls, {
        id: sessionId,
        part_numbers: batch,
      });
      const byNumber = new Map(urls.items.map((entry) => [entry.n, entry.url]));
      let cursor = 0;
      const worker = async () => {
        while (cursor < batch.length) {
          if (this.item(id)?.state !== 'uploading') return;
          const n = batch[cursor];
          cursor += 1;
          const url = n === undefined ? undefined : byNumber.get(n);
          if (n === undefined || url === undefined) continue;
          const start = (n - 1) * job.partSize;
          const slice = job.file.slice(start, Math.min(job.file.size, start + job.partSize));
          const { etag } = await putUploadBody(this.#deps.api, url, slice, { signal });
          job.parts.set(n, etag);
          job.sentBytes += slice.size;
          await callOperation(this.#deps.api, uploadSessionReportParts, {
            id: sessionId,
            parts: [{ n, etag, bytes: slice.size }],
          });
          this.#patch(id, {
            progress: Math.min(1, job.sentBytes / Math.max(1, job.file.size)),
            progressAt: this.#now(),
          });
        }
      };
      await Promise.all(Array.from({ length: PART_CONCURRENCY }, () => worker()));
      if (this.item(id)?.state !== 'uploading') return;
    }
  }

  async #complete(id: string, job: Job): Promise<void> {
    const item = this.item(id);
    if (!item?.sessionId) return;
    const session = await callOperation(this.#deps.api, uploadSessionComplete, {
      id: item.sessionId,
      ...(item.multipart
        ? { parts: [...job.parts].map(([n, etag]) => ({ n, etag })).sort((a, b) => a.n - b.n) }
        : {}),
    });
    const assetId = session.asset_id ?? item.assetId;
    if (session.dedupe_result?.action === 'warned') {
      this.#patch(id, {
        state: 'duplicate',
        progress: 1,
        assetId,
        duplicateOf: session.dedupe_result.duplicate_of,
      });
      return;
    }
    if (session.dedupe_result?.action === 'reused') {
      this.#patch(id, {
        state: 'ready',
        progress: 1,
        assetId: session.dedupe_result.duplicate_of,
        duplicateOf: session.dedupe_result.duplicate_of,
      });
      this.#settle(id);
      return;
    }
    this.#patch(id, { state: 'processing', progress: 1, assetId });
    void this.#watch(id);
  }

  /** Reads the asset until the pipeline is done with it (§12.2 polls every 3 s). */
  async #watch(id: string): Promise<void> {
    const pollMs = this.#deps.pollMs ?? 3000;
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      const item = this.item(id);
      if (item?.state !== 'processing' || item.assetId === null) return;
      let asset: Asset | undefined;
      try {
        asset = await callOperation(this.#deps.api, assetGet, { id: item.assetId });
      } catch {
        asset = undefined;
      }
      if (asset?.status === 'ready') {
        this.#patch(id, { state: 'ready' });
        this.#settle(id);
        return;
      }
      if (asset?.status === 'failed' || asset?.status === 'quarantined') {
        this.#patch(id, {
          state: 'failed',
          error: asset.failure_code ?? asset.status.toUpperCase(),
        });
        this.#settle(id);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }
}
