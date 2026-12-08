import {
  ApiError,
  MAX_INLINE_UPLOAD_BYTES,
  resolveList,
  UPLOAD_SESSION_FILTER_FIELDS,
  type assetUploadInline,
  type ListSpec,
  type uploadSessionCancel,
  type uploadSessionComplete,
  type uploadSessionCreate,
  type uploadSessionGet,
  type uploadSessionGetPartUrls,
  type uploadSessionList,
  type uploadSessionReportParts,
  type uploadSessionRetry,
} from '@commerce/contracts';
import { db, inArray, schema, sql } from '@commerce/db';
import type { AuditWriter } from '../audit/ports.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy } from '../lists/index.js';
import { auditWrite, invalid } from './assets.js';
import { predicateSql } from './filter.js';
import type { MediaDependencies } from './ports.js';
import {
  abandonSession,
  assertOpen,
  assetOf,
  completeSession,
  createSession,
  loadSession,
  PART_URL_TTL_S,
  presentSession,
  sha256Hex,
  type SessionRow,
} from './uploads.js';

const SESSION_LIST: ListSpec = {
  filters: UPLOAD_SESSION_FILTER_FIELDS,
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SESSION_COLUMNS = { id: sql`s.id`, created_at: sql`s.created_at` };
const FILTER_COLUMNS = {
  status: sql`s.status`,
  flow: sql`s.flow`,
  parent_session_id: sql`s.parent_session_id`,
  created_by_id: sql`s.created_by_id`,
};

export function uploadHandlers(deps: MediaDependencies, audit: AuditWriter) {
  const create: OperationHandler<typeof uploadSessionCreate> = async (input, context) => {
    const created = await createSession(input, context, deps, audit);
    return {
      session: presentSession(created.row),
      asset_id: created.assetUuid === null ? null : presentSession(created.row).asset_id,
      upload: created.upload,
    };
  };

  const get: OperationHandler<typeof uploadSessionGet> = async (input) =>
    presentSession(await loadSession(input.id));

  const list: OperationHandler<typeof uploadSessionList> = async (input, context) => {
    const list = resolveList(input, SESSION_LIST);
    const cursorQuery = {
      op: 'upload_session.list',
      filter: list.filter,
      search: list.search,
      sort: list.sort,
    } as never;
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const where = list.filter ? predicateSql(list.filter, FILTER_COLUMNS) : sql`true`;
    const sortSelect = sql.join(
      list.sort.map(
        (key) =>
          sql`${SESSION_COLUMNS[key.field as keyof typeof SESSION_COLUMNS]} as ${sql.identifier(key.field)}`,
      ),
      sql`, `,
    );
    const found = await db.execute<{ id: string }>(sql`
      select s.id, ${sortSelect} from upload_session s
       where ${where} and ${after ? keysetWhere(list.sort, after, SESSION_COLUMNS) : sql`true`}
       order by ${orderBy(list.sort, SESSION_COLUMNS)}
       limit ${list.first + 1}`);
    const page = buildPage(found.rows, list, cursorQuery, context.cursors);
    const rows = page.items.length
      ? await db
          .select()
          .from(schema.uploadSession)
          .where(
            inArray(
              schema.uploadSession.id,
              page.items.map((row) => row.id),
            ),
          )
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return {
      items: page.items.flatMap((item) => {
        const row = byId.get(item.id);
        return row ? [presentSession(row)] : [];
      }),
      page_info: page.page_info,
    };
  };

  const getPartUrls: OperationHandler<typeof uploadSessionGetPartUrls> = async (input) => {
    let session = await loadSession(input.id, { lock: true });
    assertOpen(session, deps);
    if (session.flow !== 'multipart' || session.part_count === null) {
      throw invalid('id', 'not_a_multipart_session');
    }
    const outOfRange = input.part_numbers.filter((n) => n > (session.part_count ?? 0));
    if (outOfRange.length > 0) throw invalid('part_numbers', 'part_out_of_range');
    if (session.status === 'created') {
      [session] = (await db
        .update(schema.uploadSession)
        .set({ status: 'uploading', version: sql`${schema.uploadSession.version} + 1` })
        .where(sql`${schema.uploadSession.id} = ${session.id}`)
        .returning()) as [SessionRow];
    }
    const items = await Promise.all(
      [...new Set(input.part_numbers)].map(async (n) => {
        const signed = await deps.storage.presignPart(
          session.staging_key ?? '',
          session.storage_upload_id ?? '',
          n,
          PART_URL_TTL_S,
        );
        return { n, url: signed.url, expires_at: signed.expiresAt.toISOString() };
      }),
    );
    return { items };
  };

  const reportParts: OperationHandler<typeof uploadSessionReportParts> = async (input, context) => {
    const session = await loadSession(input.id, { lock: true });
    assertOpen(session, deps);
    if (session.flow !== 'multipart' || session.part_count === null) {
      throw invalid('id', 'not_a_multipart_session');
    }
    const count = session.part_count;
    const bad = input.parts.findIndex((part) => part.n > count);
    if (bad >= 0) throw invalid(`parts[${String(bad)}].n`, 'part_out_of_range');
    const merged = new Map(session.parts.map((part) => [part.n, part]));
    const at = deps.now().toISOString();
    for (const part of input.parts) merged.set(part.n, { ...part, uploaded_at: at });
    const parts = [...merged.values()].sort((a, b) => a.n - b.n);
    const [row] = await db
      .update(schema.uploadSession)
      .set({
        parts,
        received_bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
        status: 'uploading',
        version: sql`${schema.uploadSession.version} + 1`,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(sql`${schema.uploadSession.id} = ${session.id}`)
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    return presentSession(row);
  };

  const complete: OperationHandler<typeof uploadSessionComplete> = async (input, context) => {
    const session = await loadSession(input.id, { lock: true });
    return presentSession(
      await completeSession(session, { parts: input.parts }, context, deps, audit),
    );
  };

  const cancel: OperationHandler<typeof uploadSessionCancel> = async (input, context) => {
    const session = await loadSession(input.id, { lock: true });
    if (!['created', 'uploading', 'awaiting_app'].includes(session.status)) {
      throw new ApiError({ code: 'STATE_TRANSITION', details: { status: session.status } });
    }
    const row = await abandonSession(
      session,
      { status: 'canceled', errorCode: 'CANCELED', failureCode: 'upload_canceled' },
      deps,
      context,
    );
    await auditWrite(audit, context, {
      operation: 'upload_session.cancel',
      action: 'update',
      resource: { type: 'upload_session', id: row.id, display: row.filename ?? row.id },
      before: { status: session.status },
      after: { status: row.status },
    });
    return presentSession(row);
  };

  const retry: OperationHandler<typeof uploadSessionRetry> = async (input) => {
    const session = await loadSession(input.id, { lock: true });
    const zipParent = session.zip_options !== null && session.parent_session_id === null;
    if (
      session.status !== 'failed' ||
      !(zipParent || ['url_import', 'zip_import'].includes(session.flow))
    ) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { status: session.status, flow: session.flow },
      });
    }
    const [row] = await db
      .update(schema.uploadSession)
      .set({
        // A ZIP parent re-runs from its stored archive (the import runner claims `uploaded`).
        status: zipParent ? 'uploaded' : 'created',
        error_code: null,
        error_message: null,
        version: sql`${schema.uploadSession.version} + 1`,
      })
      .where(sql`${schema.uploadSession.id} = ${session.id}`)
      .returning();
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    return presentSession(row);
  };

  const uploadInline: OperationHandler<typeof assetUploadInline> = async (input, context) => {
    const approx = Math.floor((input.content_base64.length * 3) / 4);
    if (approx > MAX_INLINE_UPLOAD_BYTES + 3) {
      throw new ApiError({
        code: 'PAYLOAD_TOO_LARGE',
        field: 'content_base64',
        details: { max_bytes: MAX_INLINE_UPLOAD_BYTES },
      });
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.content_base64)) {
      throw invalid('content_base64', 'not_base64');
    }
    const bytes = Buffer.from(input.content_base64, 'base64');
    if (bytes.byteLength === 0) throw invalid('content_base64', 'empty');
    if (bytes.byteLength > MAX_INLINE_UPLOAD_BYTES) {
      throw new ApiError({
        code: 'PAYLOAD_TOO_LARGE',
        field: 'content_base64',
        details: { max_bytes: MAX_INLINE_UPLOAD_BYTES },
      });
    }
    const created = await createSession(
      {
        flow: 'api_inline',
        filename: input.filename,
        declared_bytes: bytes.byteLength,
        declared_mime_type: input.declared_mime_type ?? 'application/octet-stream',
        declared_checksum_sha256: sha256Hex(bytes),
        intended_kind: input.intended_kind,
        target_folder_id: input.target_folder_id,
        visibility: input.visibility,
        asset_defaults: input.asset_defaults,
        replace_asset_id: input.replace_asset_id,
      },
      context,
      deps,
      audit,
    );
    let session = created.row;
    if (session.status !== 'completed') {
      await deps.storage.put(
        session.staging_key ?? '',
        bytes,
        session.declared_mime_type ?? 'application/octet-stream',
      );
      session = await completeSession(session, {}, context, deps, audit);
    }
    const asset = await assetOf(session);
    if (!asset) throw new ApiError({ code: 'INTERNAL' });
    return { asset, session: presentSession(session) };
  };

  return { create, get, list, getPartUrls, reportParts, complete, cancel, retry, uploadInline };
}
