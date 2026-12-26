import { createHash, randomBytes } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type assetImportFromUrl,
} from '@commerce/contracts';
import { db, eq, newId, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import { sniffFile } from '@commerce/media';
import type { z } from 'zod';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import { createCursorCodec } from '../lists/cursor.js';
import { actorOf, auditWrite, createAsset, settingsRow } from './assets.js';
import {
  embedUrl,
  oembedUrl,
  parseExternalVideo,
  posterUrls,
  type ExternalVideo,
} from './external-video.js';
import { UrlFetchError } from './fetcher.js';
import { childPath, loadFolder, refreshFolderStats } from './folders.js';
import type { MediaDependencies } from './ports.js';
import { presentAssets, presentFolder } from './present.js';
import { kindOfMime, nameFromFilename, sourceHash } from './rules.js';
import {
  completeSession,
  emitSession,
  findDuplicate,
  mergeTags,
  sessionId,
  stagingKey,
  updateSession,
  type SessionRow,
  MAX_UPLOAD_BYTES,
} from './uploads.js';
import { extractEntry, hiddenPath, parseCsv, readZip, ZipError, type ZipEntry } from './zip.js';

/**
 * F09.8: URL import (§8.1.6), external video (§8.6.6) and ZIP import (§8.1.7). The operation
 * checks and records; the network and the archive are handled by `ImportRunner`, outside the
 * request, so a slow supplier server never holds a transaction open.
 */

type ImportInput = z.output<typeof assetImportFromUrl.input>;
type ImportOutput = z.input<typeof assetImportFromUrl.output>;
type ImportItem = ImportInput['items'][number];

const OEMBED_MAX_BYTES = 1024 * 1024;
const POSTER_MAX_BYTES = 10 * 1024 * 1024;

function maxImportBytes(settings: { max_bytes: unknown }): number {
  const values = Object.values(settings.max_bytes as Record<string, number>);
  return Math.min(Math.max(0, ...values), MAX_UPLOAD_BYTES);
}

/** The single asset of an external video, created once per (provider, id) — AC-F09-23. */
async function externalVideoAsset(
  video: ExternalVideo,
  item: ImportItem,
  context: OperationContext,
  audit: AuditWriter,
): Promise<{ assetUuid: string; created: boolean }> {
  const [existing] = await db
    .select({ id: schema.asset.id })
    .from(schema.asset)
    .where(
      sql`${schema.asset.kind} = 'external_video' and ${schema.asset.deleted_at} is null
          and ${schema.asset.external_provider} = ${video.provider}
          and ${schema.asset.external_id} = ${video.id}`,
    )
    .limit(1);
  if (existing) return { assetUuid: existing.id, created: false };
  const folder =
    item.folder_id === undefined ? null : (decodePublicId('fld', item.folder_id) ?? '');
  const row = await createAsset(
    {
      kind: 'external_video',
      source: 'url_import',
      status: 'processing',
      name: item.name ?? `${video.provider} ${video.id}`,
      folder_id: folder,
      source_url: item.url,
      ...(item.visibility ? { visibility: item.visibility } : {}),
      ...(item.alt !== undefined ? { alt: item.alt } : {}),
      ...(item.title !== undefined ? { title: item.title } : {}),
      ...(item.tags ? { tags: item.tags } : {}),
      ...(item.external_reference ? { external_reference: item.external_reference } : {}),
      ...(video.hash ? { metadata: { vimeo_hash: video.hash } } : {}),
      external: {
        provider: video.provider,
        id: video.id,
        embed_url: embedUrl(video),
        status: 'unknown',
      },
    },
    context,
    audit,
  );
  return { assetUuid: row.id, created: true };
}

/** `asset.import_from_url`: per-item results; one bad URL does not fail the others. */
export async function importFromUrl(
  input: ImportInput,
  context: OperationContext,
  deps: MediaDependencies,
  audit: AuditWriter,
): Promise<ImportOutput> {
  const actor = context.principal.actor;
  const items: ImportOutput['items'] = [];
  for (const item of input.items) {
    if (item.folder_id !== undefined) {
      const folder = decodePublicId('fld', item.folder_id);
      if (folder === undefined || !(await loadFolder(folder))) {
        items.push({
          url: item.url,
          session_id: null,
          asset_id: null,
          error: { code: 'INVALID_REFERENCE', reason: 'folder_id' },
        });
        continue;
      }
    }
    const video = parseExternalVideo(item.url);
    try {
      // Same checks for a provider link: the oEmbed and poster hosts are fetched later.
      await deps.fetcher.check(item.url);
    } catch (error) {
      if (!(error instanceof UrlFetchError)) throw error;
      items.push({
        url: item.url,
        session_id: null,
        asset_id: null,
        error: { code: error.code, reason: error.reason },
      });
      continue;
    }
    let assetUuid: string | null = null;
    if (video) {
      const found = await externalVideoAsset(video, item, context, audit);
      assetUuid = found.assetUuid;
      if (!found.created) {
        items.push({
          url: item.url,
          session_id: null,
          asset_id: encodePublicId('ast', assetUuid),
          error: null,
        });
        continue;
      }
    }
    const folderUuid =
      item.folder_id === undefined ? null : (decodePublicId('fld', item.folder_id) ?? null);
    const [row] = await db
      .insert(schema.uploadSession)
      .values({
        flow: 'url_import',
        status: 'created',
        asset_id: assetUuid,
        source_url: item.url,
        target_folder_id: folderUuid,
        visibility: item.visibility ?? null,
        asset_defaults: {
          ...(item.name !== undefined ? { name: item.name } : {}),
          ...(item.alt !== undefined ? { alt: item.alt } : {}),
          ...(item.title !== undefined ? { title: item.title } : {}),
          ...(item.tags ? { tags: item.tags } : {}),
          ...(item.external_reference ? { external_reference: item.external_reference } : {}),
        },
        metadata: { on_duplicate: input.on_duplicate },
        client: { origin: context.via ? 'mcp' : 'api', ip: context.request.ip },
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    await auditWrite(audit, context, {
      operation: 'asset.import_from_url',
      action: 'create',
      resource: { type: 'upload_session', id: row.id, display: item.url },
      before: null,
      after: { flow: row.flow, source_url: row.source_url, asset_id: row.asset_id },
    });
    items.push({
      url: item.url,
      session_id: sessionId(row.id),
      asset_id: assetUuid === null ? null : encodePublicId('ast', assetUuid),
      error: null,
    });
  }
  return { items };
}

// --- the runner ------------------------------------------------------------------------------

type Claimed = {
  sessionId: string;
  environmentId: string;
  organizationId: string;
  storeId: string;
  environmentType: 'production' | 'staging' | 'development' | 'sandbox';
};

/** The context background work runs with: the session's creator as actor, for audit and events. */
function jobContext(job: Claimed, session: SessionRow): OperationContext {
  const actor = { type: session.created_by_type, id: session.created_by_id };
  return {
    requestId: `req_${randomBytes(11).toString('hex')}`,
    operation: 'media.import',
    inputHash: '',
    principal: {
      actor,
      organizationId: job.organizationId,
      environmentId: job.environmentId,
      environmentAccess: [job.environmentId],
      permissions: new Set(['assets:write']),
    },
    scope: {
      kind: 'environment',
      organizationId: job.organizationId,
      environmentId: job.environmentId,
    },
    environment: {
      id: job.environmentId,
      organizationId: job.organizationId,
      storeId: job.storeId,
      kind: job.environmentType,
      status: 'active',
    },
    apiVersion: 'latest',
    request: { ip: '127.0.0.1', userAgent: 'media-import', cookieHeader: undefined },
    response: { append: () => undefined },
    cursors: createCursorCodec('media-import'),
  } as OperationContext;
}

type Defaults = {
  name?: string;
  alt?: string | null;
  title?: string | null;
  tags?: string[];
  external_reference?: string | null;
};

export class ImportRunner {
  constructor(
    private readonly deps: MediaDependencies,
    private readonly audit: AuditWriter,
  ) {}

  /** Handles up to `limit` URL imports and ZIP archives; returns how many. */
  async tick(limit = 10): Promise<number> {
    let handled = 0;
    while (handled < limit) {
      const job = await this.claim();
      if (!job) break;
      await this.run(job);
      handled += 1;
    }
    return handled;
  }

  private claim(): Promise<Claimed | null> {
    return runCrossEnv('media_import_claim', async () => {
      const result = await db.execute<{
        id: string;
        environment_id: string;
        organization_id: string;
        store_id: string;
        type: Claimed['environmentType'];
      }>(sql`
        with next as (
          select s.id from upload_session s
           where (s.flow = 'url_import' and s.status = 'created')
              or (s.zip_options is not null and s.parent_session_id is null and s.status = 'uploaded')
           order by s.created_at
           limit 1
           for update skip locked)
        update upload_session s
           set status = case when s.flow = 'url_import' then 'uploading' else 'verifying' end,
               version = s.version + 1
          from next, environment e
         where s.id = next.id and e.id = s.environment_id
        returning s.id, s.environment_id, e.organization_id, e.store_id, e.type`);
      const row = result.rows[0];
      if (!row) return null;
      return {
        sessionId: row.id,
        environmentId: row.environment_id,
        organizationId: row.organization_id,
        storeId: row.store_id,
        environmentType: row.type,
      };
    });
  }

  private inScope<T>(job: Claimed, fn: () => Promise<T>): Promise<T> {
    return runInScope(
      { kind: 'environment', organizationId: job.organizationId, environmentId: job.environmentId },
      fn,
    );
  }

  private async load(job: Claimed) {
    return this.inScope(job, async () => {
      const [session] = await db
        .select()
        .from(schema.uploadSession)
        .where(eq(schema.uploadSession.id, job.sessionId))
        .limit(1);
      const settings = await settingsRow();
      return { session, settings };
    });
  }

  private async fail(job: Claimed, session: SessionRow, code: string, message: string) {
    await this.inScope(job, async () => {
      const failed = await updateSession(session.id, {
        status: 'failed',
        error_code: code,
        error_message: message.slice(0, 500),
      });
      if (session.asset_id !== null) {
        await db
          .update(schema.asset)
          .set({ status: 'failed', failure_code: code.toLowerCase(), failure_message: message })
          .where(
            sql`${schema.asset.id} = ${session.asset_id} and ${schema.asset.status} <> 'ready'`,
          );
      }
      await emitSession('upload_session.failed', failed);
    });
  }

  private async run(job: Claimed): Promise<void> {
    const { session } = await this.load(job);
    if (!session) return;
    try {
      if (session.zip_options !== null && session.parent_session_id === null) {
        await this.runZip(job, session);
      } else if (session.asset_id !== null) {
        await this.runExternalVideo(job, session);
      } else {
        await this.runUrl(job, session);
      }
    } catch (error) {
      if (error instanceof UrlFetchError) {
        await this.fail(job, session, error.code, error.reason);
      } else if (error instanceof ZipError) {
        await this.fail(job, session, error.code, error.message);
      } else if (error instanceof ApiError) {
        await this.fail(job, session, error.items[0]?.code ?? 'INTERNAL', error.message);
      } else {
        await this.fail(job, session, 'INTERNAL', error instanceof Error ? error.message : 'error');
      }
    }
  }

  /** §8.1.6: fetch, then the same verification and pipeline as an upload. */
  private async runUrl(job: Claimed, session: SessionRow): Promise<void> {
    const { settings } = await this.load(job);
    const fetched = await this.deps.fetcher.fetch(session.source_url ?? '', {
      maxBytes: maxImportBytes(settings),
    });
    const filename = fetched.filename ?? 'download';
    const sniffed = await sniffFile(fetched.bytes.subarray(0, 4100), filename);
    await this.inScope(job, async () => {
      const context = jobContext(job, session);
      const defaults = session.asset_defaults as Defaults;
      const kind = kindOfMime(settings.allowed_mime_types, sniffed.mime);
      if (kind === null) {
        throw new ApiError({
          code: 'UNSUPPORTED_MEDIA_TYPE',
          message: `The file type ${sniffed.mime} is not allowed.`,
        });
      }
      const max = (settings.max_bytes as Record<string, number | undefined>)[kind];
      if (max !== undefined && fetched.bytes.byteLength > max) {
        throw new ApiError(
          { code: 'FILE_TOO_LARGE', message: 'The file is larger than the limit for its kind.' },
          { status: 422 },
        );
      }
      const sha = createHash('sha256').update(fetched.bytes).digest('hex');
      if (session.metadata['on_duplicate'] !== 'create') {
        const duplicate = await findDuplicate(sha);
        if (duplicate !== null) {
          await mergeTags(duplicate, defaults.tags, context);
          const reused = await updateSession(
            session.id,
            {
              status: 'completed',
              asset_id: duplicate,
              filename,
              received_bytes: fetched.bytes.byteLength,
              dedupe_result: { duplicate_of: duplicate, action: 'reused' },
              completed_at: this.deps.now(),
            },
            context,
          );
          await emitSession('upload_session.completed', reused, context);
          return;
        }
      }
      const asset = await createAsset(
        {
          kind,
          source: 'url_import',
          name: defaults.name ?? nameFromFilename(filename),
          original_filename: filename,
          source_url: session.source_url,
          folder_id: session.target_folder_id,
          ...(session.visibility ? { visibility: session.visibility } : {}),
          ...(defaults.alt !== undefined ? { alt: defaults.alt } : {}),
          ...(defaults.title !== undefined ? { title: defaults.title } : {}),
          ...(defaults.tags ? { tags: defaults.tags } : {}),
          ...(defaults.external_reference
            ? { external_reference: defaults.external_reference }
            : {}),
        },
        context,
        this.audit,
      );
      const key = stagingKey(job.environmentId, session.id, filename);
      await this.deps.storage.put(key, fetched.bytes, sniffed.mime);
      const uploaded = await updateSession(session.id, {
        status: 'uploading',
        asset_id: asset.id,
        filename,
        declared_mime_type: sniffed.mime,
        declared_bytes: fetched.bytes.byteLength,
        staging_key: key,
      });
      await completeSession(uploaded, {}, context, this.deps, this.audit);
    });
  }

  /** §8.6.6: oEmbed, availability and the poster rendition. */
  private async runExternalVideo(job: Claimed, session: SessionRow): Promise<void> {
    const video = parseExternalVideo(session.source_url ?? '');
    if (!video) {
      throw new ApiError(
        {
          code: 'EXTERNAL_VIDEO_UNSUPPORTED',
          message: 'The link is not a YouTube, Vimeo or Wistia video.',
        },
        { status: 422 },
      );
    }
    let oembed: Record<string, unknown> | null = null;
    let status: 'available' | 'unavailable' | 'unknown' = 'unknown';
    try {
      const answer = await this.deps.fetcher.fetch(oembedUrl(video), {
        maxBytes: OEMBED_MAX_BYTES,
      });
      const parsed = JSON.parse(new TextDecoder().decode(answer.bytes)) as Record<string, unknown>;
      oembed = Object.fromEntries(
        ['title', 'author_name', 'thumbnail_url', 'width', 'height', 'duration'].flatMap((key) =>
          parsed[key] === undefined ? [] : [[key, parsed[key]]],
        ),
      );
      status = 'available';
    } catch (error) {
      if (!(error instanceof UrlFetchError) && !(error instanceof SyntaxError)) throw error;
      const code = error instanceof UrlFetchError ? error.details['status'] : undefined;
      if (code === 401 || code === 403 || code === 404) status = 'unavailable';
    }
    let poster: { bytes: Uint8Array; mime: string } | null = null;
    const thumbnail =
      typeof oembed?.['thumbnail_url'] === 'string' ? oembed['thumbnail_url'] : null;
    for (const url of posterUrls(video, thumbnail)) {
      try {
        const got = await this.deps.fetcher.fetch(url, { maxBytes: POSTER_MAX_BYTES });
        poster = { bytes: got.bytes, mime: got.contentType ?? 'image/jpeg' };
        break;
      } catch (error) {
        if (!(error instanceof UrlFetchError)) throw error;
      }
    }
    await this.inScope(job, async () => {
      const assetUuid = session.asset_id ?? '';
      if (poster) {
        const key = `env/${job.environmentId}/renditions/${assetUuid}/external_poster.jpg`;
        await this.deps.storage.put(key, poster.bytes, poster.mime);
        await db.insert(schema.assetRendition).values({
          asset_id: assetUuid,
          role: 'external_poster',
          mime_type: poster.mime,
          storage_key: key,
          bytes: poster.bytes.byteLength,
          status: 'ready',
        });
      }
      const width = typeof oembed?.['width'] === 'number' ? oembed['width'] : null;
      const height = typeof oembed?.['height'] === 'number' ? oembed['height'] : null;
      const duration = typeof oembed?.['duration'] === 'number' ? oembed['duration'] : null;
      const [updated] = await db
        .update(schema.asset)
        .set({
          status: 'ready',
          oembed,
          external_status: status,
          ...(width !== null ? { width } : {}),
          ...(height !== null ? { height } : {}),
          ...(duration !== null ? { duration_ms: Math.round(duration * 1000) } : {}),
          ready_at: this.deps.now(),
          ...(status === 'unavailable'
            ? { failure_code: 'external_video_unavailable', failure_message: null }
            : {}),
        })
        .where(eq(schema.asset.id, assetUuid))
        .returning();
      const done = await updateSession(session.id, {
        status: 'completed',
        completed_at: this.deps.now(),
      });
      await emitSession('upload_session.completed', done);
      if (updated) {
        const [presented] = await presentAssets([updated]);
        if (presented) {
          await emitEvent({
            type: 'asset.ready',
            subject: { id: updated.id },
            data: presented,
            actor: { type: 'system', id: null },
          });
        }
      }
    });
  }

  /** §8.1.7: one child session and asset per entry, folders as in the archive. */
  private async runZip(job: Claimed, parent: SessionRow): Promise<void> {
    const archive = await this.deps.storage.get(parent.staging_key ?? '');
    if (!archive) throw new ZipError('ZIP_INVALID', 'archive missing');
    const options = parent.zip_options ?? {};
    const preserve = options['preserve_folders'] !== false;
    const skipHidden = options['skip_hidden'] !== false;
    const applyManifest = options['apply_manifest'] !== false;
    const { entries, skipped } = readZip(archive, { skipHidden });

    let manifest = new Map<string, Record<string, string>>();
    const manifestEntry = entries.find((entry) => entry.path.toLowerCase() === 'manifest.csv');
    if (applyManifest && manifestEntry) {
      const rows = parseCsv(new TextDecoder().decode(extractEntry(archive, manifestEntry)));
      manifest = new Map(rows.map((row) => [row['filename'] ?? '', row]));
    }
    const files = entries.filter((entry) => entry !== manifestEntry);
    const used = new Set<string>();
    const stats = {
      entries_total: files.length,
      entries_done: 0,
      entries_failed: 0,
      entries_skipped: skipped.filter((entry) => entry.reason !== 'directory').length,
      skipped: skipped
        .filter((entry) => entry.reason !== 'directory')
        .slice(0, 1000)
        .map((entry) => ({ path: entry.path, reason: entry.reason })),
      failures: [] as { path: string; code: string }[],
      warnings: [] as { row: string; reason: string }[],
    };
    const folders = new Map<string, string | null>();

    for (const entry of files) {
      const row = manifest.get(entry.path) ?? manifest.get(entry.path.split('/').pop() ?? '');
      if (row) used.add(row['filename'] ?? '');
      try {
        await this.inScope(job, () =>
          this.zipEntry(job, parent, archive, entry, row, preserve, folders),
        );
        stats.entries_done += 1;
      } catch (error) {
        stats.entries_failed += 1;
        const code =
          error instanceof ApiError
            ? (error.items[0]?.code ?? 'INTERNAL')
            : error instanceof ZipError
              ? error.code
              : 'INTERNAL';
        if (stats.failures.length < 1000) stats.failures.push({ path: entry.path, code });
      }
    }
    for (const name of manifest.keys()) {
      if (!used.has(name) && stats.warnings.length < 1000) {
        stats.warnings.push({ row: name, reason: 'no_matching_entry' });
      }
    }
    await this.inScope(job, async () => {
      const done = await updateSession(parent.id, {
        status: 'completed',
        zip_stats: stats,
        completed_at: this.deps.now(),
      });
      await this.deps.storage.delete(parent.staging_key ?? '');
      await emitSession('upload_session.completed', done);
    });
  }

  /** The folder for an entry's directory under the parent's target, created when missing. */
  private async ensureFolder(
    base: string | null,
    path: string,
    cache: Map<string, string | null>,
    context: OperationContext,
  ): Promise<string | null> {
    const dirs = path
      .split('/')
      .slice(0, -1)
      .filter((dir) => dir !== '' && !hiddenPath(dir));
    let current = base;
    let key = base ?? '';
    for (const name of dirs) {
      key = `${key}/${name.toLowerCase()}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        current = cached;
        continue;
      }
      const [found] = await db
        .select({ id: schema.assetFolder.id })
        .from(schema.assetFolder)
        .where(
          sql`coalesce(${schema.assetFolder.parent_id}, '00000000-0000-0000-0000-000000000000'::uuid)
              = coalesce(${current}::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
            and lower(${schema.assetFolder.name}) = lower(${name.slice(0, 100)})`,
        )
        .limit(1);
      if (found) {
        current = found.id;
      } else {
        const parent = current === null ? null : ((await loadFolder(current)) ?? null);
        const actor = context.principal.actor;
        const [made] = await db
          .insert(schema.assetFolder)
          .values({
            name: name.slice(0, 100),
            parent_id: current,
            ...childPath(parent, name.slice(0, 100)),
            created_by_type: actor.type,
            created_by_id: actor.id,
            updated_by_type: actor.type,
            updated_by_id: actor.id,
          })
          .returning();
        if (!made) throw new ApiError({ code: 'INTERNAL' });
        await emitEvent({
          type: 'asset_folder.created',
          subject: { id: made.id },
          data: presentFolder(made),
          actor: actorOf(context),
          correlationId: context.requestId,
        });
        current = made.id;
      }
      cache.set(key, current);
    }
    return current;
  }

  private async zipEntry(
    job: Claimed,
    parent: SessionRow,
    archive: Uint8Array,
    entry: ZipEntry,
    manifestRow: Record<string, string> | undefined,
    preserve: boolean,
    folders: Map<string, string | null>,
  ): Promise<void> {
    const context = jobContext(job, parent);
    const settings = await settingsRow();
    const filename = entry.path.split('/').pop() ?? entry.path;
    const bytes = extractEntry(archive, entry);
    if (bytes.byteLength === 0) {
      throw new ApiError({ code: 'EMPTY_FILE', message: 'The entry is empty.' }, { status: 422 });
    }
    const sniffed = await sniffFile(bytes.subarray(0, 4100), filename);
    // A ZIP inside the ZIP is stored as an `other` asset, never expanded (depth 1).
    const kind = kindOfMime(settings.allowed_mime_types, sniffed.mime);
    if (kind === null) throw new ApiError({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    const max = (settings.max_bytes as Record<string, number | undefined>)[kind];
    if (max !== undefined && bytes.byteLength > max) {
      throw new ApiError(
        { code: 'FILE_TOO_LARGE', message: 'The file is larger than the limit for its kind.' },
        { status: 422 },
      );
    }
    const manifestFolder = manifestRow?.['folder'];
    const folder = manifestFolder
      ? await this.ensureFolder(parent.target_folder_id, `${manifestFolder}/x`, folders, context)
      : preserve
        ? await this.ensureFolder(parent.target_folder_id, entry.path, folders, context)
        : parent.target_folder_id;
    const defaults = parent.asset_defaults as Defaults;
    const tags = [
      ...(defaults.tags ?? []),
      ...(manifestRow?.['tags'] ? manifestRow['tags'].split('|').map((tag) => tag.trim()) : []),
    ].filter((tag) => tag !== '');
    const asset = await createAsset(
      {
        kind,
        source: 'zip_import',
        name: manifestRow?.['name'] || nameFromFilename(filename),
        original_filename: filename,
        folder_id: folder,
        ...(parent.visibility ? { visibility: parent.visibility } : {}),
        ...(manifestRow?.['alt'] ? { alt: manifestRow['alt'] } : {}),
        ...(manifestRow?.['title'] ? { title: manifestRow['title'] } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        ...(manifestRow?.['external_reference']
          ? { external_reference: manifestRow['external_reference'] }
          : {}),
      },
      context,
      this.audit,
    );
    // `alt@<locale>` columns become published translations (§8.1.7 manifest).
    for (const [column, value] of Object.entries(manifestRow ?? {})) {
      const locale = /^alt@(.+)$/.exec(column)?.[1];
      if (!locale || value === '') continue;
      await db.insert(schema.assetTranslation).values({
        asset_id: asset.id,
        locale,
        alt: value,
        translated_by: 'human',
        status: 'published',
        source_hash: sourceHash(asset),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      });
    }
    const childId = newId();
    const key = stagingKey(job.environmentId, childId, filename);
    await this.deps.storage.put(key, bytes, sniffed.mime);
    const actor = context.principal.actor;
    const [child] = await db
      .insert(schema.uploadSession)
      .values({
        id: childId,
        flow: 'zip_import',
        status: 'uploading',
        parent_session_id: parent.id,
        asset_id: asset.id,
        filename,
        declared_mime_type: sniffed.mime,
        declared_bytes: Math.max(bytes.byteLength, 1),
        staging_key: key,
        target_folder_id: folder,
        visibility: parent.visibility,
        created_by_type: actor.type,
        created_by_id: actor.id,
        updated_by_type: actor.type,
        updated_by_id: actor.id,
      })
      .returning();
    if (!child) throw new ApiError({ code: 'INTERNAL' });
    await completeSession(child, {}, context, this.deps, this.audit);
    await refreshFolderStats([folder]);
  }
}
