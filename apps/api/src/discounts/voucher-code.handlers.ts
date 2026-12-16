import { randomUUID } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  discountError,
  encodePublicId,
  MAX_SYNC_GENERATE,
  resolveList,
  type DiscountCodeBatch,
  type discountCodeBatchCancel,
  type discountCodeBatchGet,
  type discountCodeBatchList,
  type ListSpec,
  type VoucherCode,
  type voucherCodeAdd,
  type voucherCodeBulkDeactivate,
  type voucherCodeBulkDelete,
  type voucherCodeExport,
  type voucherCodeGenerate,
  type voucherCodeImport,
  type voucherCodeList,
  type voucherCodeUpdate,
} from '@commerce/contracts';
import { and, db, eq, runCrossEnv, runInScope, schema, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
  type EventContext,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  codeSpace,
  codeState,
  minRandomChars,
  normalizeCode,
  patternOf,
  randomSlots,
  renderCode,
  validCodeLength,
  type Charset,
} from './codes.js';
import { normalizeEmail } from './identity.js';
import type { DiscountDependencies } from './ports.js';
import {
  constraintError,
  findVoucher,
  inList,
  insertCodes,
  prepareCode,
  vccId,
  vchId,
} from './voucher.handlers.js';

// F13 §5.9, §8.9 voucher codes (slice F13.9): list with the derived state, add, generate (in the
// request up to 1 000, else a batch job), CSV import (batch job) and export, update, bulk
// deactivate/delete, and the code batches.

type CodeRow = schema.VoucherCodeRow;
type BatchRow = schema.DiscountCodeBatchRow;
type VoucherRow = schema.VoucherRow;
type CodeValues = Omit<typeof schema.voucherCode.$inferInsert, 'environment_id' | 'voucher_id'>;

export const DISCOUNTS_CODES_JOB = 'discounts.codes';
const INSERT_CHUNK = 5000;
const MAX_ERROR_ROWS = 1000;
const batchId = (id: string) => encodePublicId('dcb', id);
const isSet = <T>(value: T): value is NonNullable<T> => value !== null && value !== undefined;
const iso = (value: Date | null) => (value === null ? null : new Date(value).toISOString());

const systemContext = (): EventContext => ({
  requestId: randomUUID(),
  principal: { actor: { type: 'system', id: null } },
});

// ---------------------------------------------------------------------------------------------
// Presentation

export function presentCode(row: CodeRow, voucher: VoucherRow, now: Date): VoucherCode {
  return {
    id: vccId(row.id),
    voucher_id: vchId(row.voucher_id),
    code: row.code.toUpperCase(),
    state: codeState(row, voucher, now),
    is_active: row.is_active,
    max_uses: row.max_uses,
    use_count: row.use_count,
    assigned_customer_id: row.assigned_customer_id
      ? encodePublicId('cus', row.assigned_customer_id)
      : null,
    assigned_email: row.assigned_email,
    issued_source: row.issued_source,
    issue_reference: row.issue_reference,
    batch_id: row.batch_id ? batchId(row.batch_id) : null,
    starts_at: iso(row.starts_at),
    expires_at: iso(row.expires_at),
    first_used_at: iso(row.first_used_at),
    last_used_at: iso(row.last_used_at),
    deactivated_at: iso(row.deactivated_at),
    metadata: row.metadata,
    created_at: new Date(row.created_at).toISOString(),
  };
}

export function presentBatch(row: BatchRow): DiscountCodeBatch {
  return {
    id: batchId(row.id),
    target: row.target,
    kind: row.kind,
    voucher_id: row.voucher_id ? vchId(row.voucher_id) : null,
    status: row.status,
    // The inline CSV of an import is not echoed back.
    params: Object.fromEntries(Object.entries(row.params).filter(([key]) => key !== 'csv')),
    requested_count: row.requested_count,
    created_count: row.created_count,
    skipped_count: row.skipped_count,
    errors: row.error_rows,
    started_at: iso(row.started_at),
    completed_at: iso(row.completed_at),
    error: row.error,
    created_at: new Date(row.created_at).toISOString(),
  };
}

/** §7.2 derived state in SQL (`c` = voucher_code, `v` = voucher). */
const stateSql = (now: Date): SQL => sql`(case
  when not c.is_active then 'inactive'
  when coalesce(c.starts_at, v.starts_at) > ${now.toISOString()}::timestamptz then 'not_started'
  when v.status in ('ended','archived') or coalesce(c.expires_at, v.ends_at) <= ${now.toISOString()}::timestamptz then 'expired'
  when c.max_uses is not null and c.use_count >= c.max_uses then 'used_up'
  else 'available' end)`;

const CODE_LIST_SPEC: ListSpec = {
  filters: {
    state: ['eq', 'neq', 'in', 'nin'],
    is_active: ['eq'],
    issued_source: ['eq', 'in'],
    batch_id: ['eq', 'in'],
    assigned_customer_id: ['eq', 'in'],
    assigned_email: ['eq'],
    use_count: ['eq', 'gt', 'gte', 'lt', 'lte'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    expires_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at', 'code', 'use_count', 'last_used_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const CODE_SORT: SortColumns = {
  id: sql`c.id`,
  created_at: sql`c.created_at`,
  code: sql`upper(c.code::text)`,
  use_count: sql`c.use_count`,
  last_used_at: sql`c.last_used_at`,
};
const codeFilters = (now: Date): FilterColumns => ({
  id: { expr: sql`c.id`, type: 'uuid', prefix: 'vcc' },
  state: { expr: stateSql(now), type: 'text' },
  is_active: { expr: sql`c.is_active`, type: 'boolean' },
  issued_source: { expr: sql`c.issued_source`, type: 'text' },
  batch_id: { expr: sql`c.batch_id`, type: 'uuid', prefix: 'dcb' },
  assigned_customer_id: { expr: sql`c.assigned_customer_id`, type: 'uuid', prefix: 'cus' },
  assigned_email: { expr: sql`lower(c.assigned_email::text)`, type: 'text' },
  use_count: { expr: sql`c.use_count`, type: 'number' },
  created_at: { expr: sql`c.created_at`, type: 'timestamp' },
  expires_at: { expr: sql`c.expires_at`, type: 'timestamp' },
});

const BATCH_LIST_SPEC: ListSpec = {
  filters: {
    voucher_id: ['eq', 'in'],
    kind: ['eq', 'in'],
    status: ['eq', 'neq', 'in', 'nin'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const BATCH_SORT: SortColumns = { id: sql`id`, created_at: sql`created_at` };
const BATCH_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'dcb' },
  voucher_id: { expr: sql`voucher_id`, type: 'uuid', prefix: 'vch' },
  kind: { expr: sql`kind`, type: 'text' },
  status: { expr: sql`status`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
};

// ---------------------------------------------------------------------------------------------
// CSV

/** RFC 4180 rows: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const body = text.startsWith('﻿') ? text.slice(1) : text;
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i] as string;
    if (quoted) {
      if (char === '"') {
        if (body[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && body[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ''));
}

const csvCell = (value: unknown): string => {
  const text =
    value === null || value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type ImportRow = { row: number; values: CodeValues };
type RowError = { row: number; code: string; error: string };

/** The rows of an import file, checked; rejected rows come back as errors. */
export function readImport(text: string, batch: string): { rows: ImportRow[]; errors: RowError[] } {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((cell) => cell.trim().toLowerCase());
  const errors: RowError[] = [];
  if (!header.includes('code')) {
    return { rows: [], errors: [{ row: 1, code: '', error: 'missing_code_column' }] };
  }
  const at = (cells: string[], name: string) => {
    const index = header.indexOf(name);
    return index === -1 ? '' : (cells[index] ?? '').trim();
  };
  const seen = new Set<string>();
  const rows: ImportRow[] = [];
  for (const [index, cells] of table.slice(1).entries()) {
    const line = index + 2;
    const raw = at(cells, 'code');
    const code = normalizeCode(raw);
    const fail = (error: string) => errors.push({ row: line, code: raw, error });
    if (code === null || !validCodeLength(code)) {
      fail('invalid_code_format');
      continue;
    }
    if (seen.has(code)) {
      fail('duplicate_in_file');
      continue;
    }
    const maxUses = at(cells, 'max_uses');
    if (maxUses !== '' && !/^[1-9]\d{0,8}$/.test(maxUses)) {
      fail('invalid_max_uses');
      continue;
    }
    const dates: Record<string, Date | null> = {};
    let badDate = false;
    for (const name of ['starts_at', 'expires_at']) {
      const value = at(cells, name);
      const date = value === '' ? null : new Date(value);
      if (date !== null && Number.isNaN(date.getTime())) badDate = true;
      dates[name] = date;
    }
    if (badDate) {
      fail('invalid_date');
      continue;
    }
    if (dates['starts_at'] && dates['expires_at'] && dates['expires_at'] <= dates['starts_at']) {
      fail('expires_before_start');
      continue;
    }
    const email = at(cells, 'assigned_email');
    if (email !== '' && !EMAIL.test(email)) {
      fail('invalid_email');
      continue;
    }
    const customerRef = at(cells, 'assigned_customer');
    let customer: string | null = null;
    if (customerRef !== '') {
      const id = decodePublicId('cus', customerRef);
      if (id === undefined) {
        fail('invalid_customer');
        continue;
      }
      customer = id;
    }
    const metadata: Record<string, unknown> = {};
    for (const [column, name] of header.entries()) {
      if (name.startsWith('metadata.') && (cells[column] ?? '').trim() !== '')
        metadata[name.slice(9)] = (cells[column] ?? '').trim();
    }
    seen.add(code);
    rows.push({
      row: line,
      values: {
        code,
        max_uses: maxUses === '' ? null : Number(maxUses),
        starts_at: dates['starts_at'] ?? null,
        expires_at: dates['expires_at'] ?? null,
        assigned_email: email === '' ? null : normalizeEmail(email),
        assigned_customer_id: customer,
        issued_source: 'imported',
        batch_id: batch,
        metadata,
      },
    });
  }
  return { rows, errors };
}

// ---------------------------------------------------------------------------------------------
// Batch processing

type GenerateSpec = {
  pattern: string;
  charset: Charset;
  max_uses: number | null;
  starts_at: string | null;
  expires_at: string | null;
  assign_to_customer_ids: string[] | null;
};

/** Inserts rows skipping existing codes; returns the inserted rows. */
async function insertSkipping(
  environmentId: string,
  voucherId: string,
  rows: CodeValues[],
  context: EventContext,
): Promise<CodeRow[]> {
  if (rows.length === 0) return [];
  try {
    return await db
      .insert(schema.voucherCode)
      .values(
        rows.map((row) => ({
          ...row,
          environment_id: environmentId,
          voucher_id: voucherId,
          issued_by_type: context.principal.actor.type as CodeRow['issued_by_type'],
          issued_by_id: context.principal.actor.id,
        })),
      )
      .onConflictDoNothing()
      .returning();
  } catch (error) {
    throw constraintError(error, 'codes');
  }
}

async function runGenerate(batch: BatchRow, context: EventContext): Promise<Partial<BatchRow>> {
  const spec = batch.params as unknown as GenerateSpec;
  const voucherId = batch.voucher_id as string;
  const quantity = batch.requested_count;
  const assignees = spec.assign_to_customer_ids ?? [];
  let created = 0;
  let skipped = 0;
  while (created < quantity) {
    const need = Math.min(INSERT_CHUNK, quantity - created);
    const codes = new Set<string>();
    while (codes.size < need) codes.add(renderCode(spec.pattern, spec.charset));
    const rows: CodeValues[] = [...codes].map((code, index) => ({
      code,
      max_uses: spec.max_uses,
      starts_at: spec.starts_at ? new Date(spec.starts_at) : null,
      expires_at: spec.expires_at ? new Date(spec.expires_at) : null,
      assigned_customer_id: assignees[created + index] ?? null,
      issued_source: 'generated',
      batch_id: batch.id,
    }));
    const inserted = await insertSkipping(batch.environment_id, voucherId, rows, context);
    created += inserted.length;
    skipped += need - inserted.length;
    if (skipped > quantity) throw discountError('TOO_MANY_COLLISIONS');
  }
  return { created_count: created, skipped_count: skipped };
}

class BatchFailure extends Error {
  constructor(
    readonly reason: string,
    readonly errors: RowError[] = [],
  ) {
    super(reason);
  }
}

async function runImport(
  batch: BatchRow,
  deps: DiscountDependencies,
  context: EventContext,
): Promise<Partial<BatchRow>> {
  const params = batch.params as { csv?: string; asset_id?: string; mode: string };
  let text = params.csv ?? null;
  if (text === null && params.asset_id) {
    const id = decodePublicId('ast', params.asset_id);
    text = id === undefined ? null : await deps.importFiles.read(id);
  }
  if (text === null) throw new BatchFailure('asset_unavailable');
  const { rows, errors } = readImport(text, batch.id);
  if (errors.some((error) => error.error === 'missing_code_column'))
    throw new BatchFailure('missing_code_column', errors);
  let created = 0;
  let skipped = 0;
  for (let start = 0; start < rows.length; start += INSERT_CHUNK) {
    const chunk = rows.slice(start, start + INSERT_CHUNK);
    const existing = await db.execute<{ code: string }>(sql`
      select upper(code::text) as code from voucher_code where environment_id = ${batch.environment_id}
      and upper(code::text) in (${sql.join(
        chunk.map((row) => sql`${row.values.code}`),
        sql`, `,
      )})`);
    const taken = new Set(existing.rows.map((row) => row.code));
    const duplicates = chunk.filter((row) => taken.has(row.values.code));
    for (const row of duplicates)
      errors.push({ row: row.row, code: row.values.code, error: 'duplicate_code' });
    if (duplicates.length > 0 && params.mode === 'fail_on_duplicate') {
      throw new BatchFailure('duplicate_code', errors);
    }
    const fresh = chunk.filter((row) => !taken.has(row.values.code)).map((row) => row.values);
    const inserted = await insertSkipping(
      batch.environment_id,
      batch.voucher_id as string,
      fresh,
      context,
    );
    created += inserted.length;
    skipped += chunk.length - inserted.length;
  }
  errors.sort((a, b) => a.row - b.row);
  return {
    requested_count: Math.max(1, rows.length + errors.length - skipped),
    created_count: created,
    skipped_count: skipped + errors.length - skipped,
    error_rows: errors.slice(0, MAX_ERROR_ROWS),
  };
}

/** Runs a claimed batch inside the current scope; marks it completed and emits once. */
export async function processBatch(
  batch: BatchRow,
  deps: DiscountDependencies,
  context: EventContext,
): Promise<BatchRow> {
  const started = deps.now();
  const result =
    batch.kind === 'generate'
      ? await runGenerate(batch, context)
      : await runImport(batch, deps, context);
  const [done] = await db
    .update(schema.discountCodeBatch)
    .set({
      ...result,
      status: 'completed',
      started_at: batch.started_at ?? started,
      completed_at: deps.now(),
      updated_at: deps.now(),
    })
    .where(eq(schema.discountCodeBatch.id, batch.id))
    .returning();
  if ((result.created_count ?? 0) > 0) {
    await emit(context, 'voucher.codes_created', batch.voucher_id as string, {
      voucher_id: vchId(batch.voucher_id as string),
      batch_id: batchId(batch.id),
      count: result.created_count ?? 0,
    });
  }
  return done as BatchRow;
}

/**
 * The `discounts.codes` job (§8.9): lists the environments with pending batches, then runs each
 * batch in its own scoped transaction. A failing batch is rolled back and marked failed in a
 * second transaction.
 */
export function codeBatchJob(deps: DiscountDependencies) {
  return {
    async tick(maxPerEnvironment = 5): Promise<number> {
      const due = await runCrossEnv('discount_code_batch_claim', async () => {
        const rows = await db.execute<{ environment_id: string; organization_id: string }>(sql`
          select distinct b.environment_id, e.organization_id
          from discount_code_batch b join environment e on e.id = b.environment_id
          where b.status = 'pending' and b.target = 'voucher_code'`);
        return rows.rows;
      });
      let done = 0;
      for (const item of due) {
        const scope = {
          kind: 'environment' as const,
          organizationId: item.organization_id,
          environmentId: item.environment_id,
        };
        for (let n = 0; n < maxPerEnvironment; n += 1) {
          let claimed: string | undefined;
          try {
            claimed = await runInScope(scope, async () => {
              const found = await db.execute<{ id: string }>(sql`
                select id from discount_code_batch
                where environment_id = ${item.environment_id} and status = 'pending' and target = 'voucher_code'
                order by created_at limit 1 for update skip locked`);
              const id = found.rows[0]?.id;
              if (!id) return undefined;
              const [batch] = await db
                .update(schema.discountCodeBatch)
                .set({ status: 'running', started_at: deps.now(), updated_at: deps.now() })
                .where(eq(schema.discountCodeBatch.id, id))
                .returning();
              await processBatch(batch as BatchRow, deps, systemContext());
              return id;
            });
          } catch (error) {
            const failure =
              error instanceof BatchFailure
                ? { reason: error.reason, errors: error.errors }
                : error instanceof ApiError
                  ? { reason: error.items[0]?.code ?? 'failed', errors: [] }
                  : { reason: 'internal_error', errors: [] };
            // The batch row was rolled back to pending; mark the oldest pending one failed.
            claimed = await runInScope(scope, async () => {
              const found = await db.execute<{ id: string }>(sql`
                select id from discount_code_batch
                where environment_id = ${item.environment_id} and status = 'pending' and target = 'voucher_code'
                order by created_at limit 1 for update skip locked`);
              const id = found.rows[0]?.id;
              if (!id) return undefined;
              await db
                .update(schema.discountCodeBatch)
                .set({
                  status: 'failed',
                  error: failure.reason,
                  error_rows: failure.errors.slice(0, MAX_ERROR_ROWS),
                  completed_at: deps.now(),
                  updated_at: deps.now(),
                })
                .where(eq(schema.discountCodeBatch.id, id));
              return id;
            });
          }
          if (claimed === undefined) break;
          done += 1;
        }
      }
      return done;
    },
  };
}

/** Bulk results in the order of the requested ids. */
function inInputOrder<R extends { id: string }>(ids: readonly string[], results: R[]): R[] {
  const position = new Map(ids.map((id, index) => [id, index]));
  return results.sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

// ---------------------------------------------------------------------------------------------
// Handlers

export function voucherCodeHandlers(deps: DiscountDependencies) {
  async function findCode(environmentId: string, ref: string, lock = false): Promise<CodeRow> {
    const id = decodePublicId('vcc', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.voucherCode)
      .where(
        and(eq(schema.voucherCode.environment_id, environmentId), eq(schema.voucherCode.id, id)),
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function findBatch(environmentId: string, ref: string, lock = false): Promise<BatchRow> {
    const id = decodePublicId('dcb', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.discountCodeBatch)
      .where(
        and(
          eq(schema.discountCodeBatch.environment_id, environmentId),
          eq(schema.discountCodeBatch.id, id),
        ),
      )
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function vouchersOf(ids: readonly string[]): Promise<Map<string, VoucherRow>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await db
      .select()
      .from(schema.voucher)
      .where(sql`${schema.voucher.id} in (${inList(unique)})`);
    return new Map(rows.map((row) => [row.id, row]));
  }

  const assertWritable = (voucher: VoucherRow) => {
    if (voucher.status === 'archived') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: 'archived', operation: 'add_codes' },
      });
    }
  };

  async function createBatch(
    voucher: VoucherRow,
    kind: 'generate' | 'import',
    params: Record<string, unknown>,
    requested: number,
    context: OperationContext,
  ): Promise<BatchRow> {
    const [batch] = await db
      .insert(schema.discountCodeBatch)
      .values({
        environment_id: voucher.environment_id,
        target: 'voucher_code',
        kind,
        voucher_id: voucher.id,
        params,
        requested_count: requested,
        created_by_type: context.principal.actor.type,
        created_by_id: context.principal.actor.id,
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .returning();
    if (!batch) throw new ApiError({ code: 'INTERNAL' });
    await writeAudit(deps.audit, context, {
      operation: `voucher_code.${kind}`,
      action: 'create',
      resource: {
        type: 'discount_code_batch',
        id: batch.id,
        display: voucher.name,
        parent: { type: 'voucher', id: voucher.id },
      },
      after: { ...batch, params: presentBatch(batch).params },
    });
    return batch;
  }

  /** Ids or every code of a batch, for the bulk operations. */
  async function bulkTargets(
    environmentId: string,
    input: { ids?: string[] | undefined; batch_id?: string | undefined },
  ): Promise<{ rows: CodeRow[]; missing: string[] }> {
    if (input.batch_id !== undefined) {
      const batch = await findBatch(environmentId, input.batch_id);
      const rows = await db
        .select()
        .from(schema.voucherCode)
        .where(eq(schema.voucherCode.batch_id, batch.id))
        .for('update');
      return { rows, missing: [] };
    }
    const refs = input.ids ?? [];
    const raw = refs.map((ref) => decodePublicId('vcc', ref));
    const valid = raw.filter((id): id is string => id !== undefined);
    const rows =
      valid.length === 0
        ? []
        : await db
            .select()
            .from(schema.voucherCode)
            .where(
              sql`${schema.voucherCode.environment_id} = ${environmentId} and ${schema.voucherCode.id} in (${inList(valid)})`,
            )
            .for('update');
    const found = new Set(rows.map((row) => row.id));
    const missing = refs.filter((_, index) => {
      const id = raw[index];
      return id === undefined || !found.has(id);
    });
    return { rows, missing };
  }

  return {
    list: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.voucher_id, { field: 'voucher_id' });
      const now = deps.now();
      const list = resolveList(input, CODE_LIST_SPEC);
      const cursorQuery = {
        op: 'voucher_code.list',
        voucher: voucher.id,
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const search = list.search
        ? sql`upper(c.code::text) like ${`${normalizeCode(list.search) ?? list.search.toUpperCase()}%`}`
        : sql`true`;
      const base = sql`c.voucher_id = ${voucher.id} and ${predicateToSql(list.filter, codeFilters(now))} and ${search}`;
      const found = await db.execute<{ id: string }>(sql`
        select c.id, c.created_at, upper(c.code::text) as code_key, c.use_count, c.last_used_at
        from voucher_code c join voucher v on v.id = c.voucher_id
        where ${base} and ${after ? keysetWhere(list.sort, after, CODE_SORT) : sql`true`}
        order by ${orderBy(list.sort, CODE_SORT)}
        limit ${list.first + 1}`);
      const cursorSort = list.sort.map((key) =>
        key.field === 'code' ? { ...key, field: 'code_key' } : key,
      );
      const page = buildPage(
        found.rows,
        { ...list, sort: cursorSort },
        cursorQuery,
        context.cursors,
      );
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(sql`
          select count(*)::text as n from voucher_code c join voucher v on v.id = c.voucher_id where ${base}`);
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.voucherCode)
              .where(sql`${schema.voucherCode.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids
          .map((id) => byId.get(id))
          .filter((row): row is CodeRow => row !== undefined)
          .map((row) => presentCode(row, voucher, now)),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof voucherCodeList>,

    add: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.voucher_id, {
        lock: true,
        field: 'voucher_id',
      });
      assertWritable(voucher);
      const prepared = input.codes.map((code, index) =>
        prepareCode(code, `codes[${String(index)}]`, {
          max_uses: voucher.default_code_max_uses,
          source: 'manual',
        }),
      );
      const rows = await insertCodes(environment.id, voucher.id, prepared, context);
      await writeAudit(deps.audit, context, {
        operation: 'voucher_code.add',
        action: 'create',
        resource: { type: 'voucher', id: voucher.id, display: voucher.name },
        after: { codes: rows.map((row) => row.code.toUpperCase()) },
      });
      await emit(context, 'voucher.codes_created', voucher.id, {
        voucher_id: vchId(voucher.id),
        batch_id: null,
        count: rows.length,
      });
      const now = deps.now();
      return { items: rows.map((row) => presentCode(row, voucher, now)) };
    }) satisfies OperationHandler<typeof voucherCodeAdd>,

    generate: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.voucher_id, {
        lock: true,
        field: 'voucher_id',
      });
      assertWritable(voucher);
      if (
        isSet(input.pattern) &&
        (isSet(input.prefix) || isSet(input.suffix) || isSet(input.length))
      )
        throw invalid('pattern', 'pattern_or_prefix_length');
      const pattern = patternOf(input);
      if (!validCodeLength(pattern)) throw invalid('pattern', 'invalid_code_format');
      const slots = randomSlots(pattern);
      if (slots === 0) throw invalid('pattern', 'no_random_characters');
      const charset = input.charset;
      if (codeSpace(charset, slots) < 100n * BigInt(input.quantity)) {
        throw discountError('CODE_SPACE_TOO_SMALL', 'pattern', {
          random_chars: slots,
          min_random_chars: minRandomChars(charset, input.quantity),
        });
      }
      if (input.starts_at && input.expires_at && input.expires_at <= input.starts_at)
        throw invalid('expires_at', 'must_be_after_starts_at');
      let assignees: string[] | null = null;
      if (isSet(input.assign_to_customer_ids)) {
        if (input.assign_to_customer_ids.length !== input.quantity)
          throw invalid('assign_to_customer_ids', 'must_match_quantity');
        assignees = input.assign_to_customer_ids.map((ref, index) => {
          const id = decodePublicId('cus', ref);
          if (id === undefined)
            throw invalid(`assign_to_customer_ids[${String(index)}]`, 'invalid_id');
          return id;
        });
      }
      const params: GenerateSpec = {
        pattern,
        charset,
        max_uses: input.max_uses === undefined ? voucher.default_code_max_uses : input.max_uses,
        starts_at: input.starts_at ?? null,
        expires_at: input.expires_at ?? null,
        assign_to_customer_ids: assignees,
      };
      const batch = await createBatch(voucher, 'generate', params, input.quantity, context);
      if (input.quantity > MAX_SYNC_GENERATE) return presentBatch(batch);
      return presentBatch(await processBatch(batch, deps, context));
    }) satisfies OperationHandler<typeof voucherCodeGenerate>,

    import: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.voucher_id, {
        lock: true,
        field: 'voucher_id',
      });
      assertWritable(voucher);
      let requested = 1;
      if (input.csv !== undefined) {
        const rows = parseCsv(input.csv);
        if (rows.length < 2) throw invalid('csv', 'no_rows');
        requested = Math.min(rows.length - 1, 1_000_000);
      } else if (decodePublicId('ast', input.asset_id as string) === undefined) {
        throw invalid('asset_id', 'invalid_id');
      }
      const params: Record<string, unknown> = { mode: input.mode };
      if (input.csv !== undefined) params['csv'] = input.csv;
      if (input.asset_id !== undefined) params['asset_id'] = input.asset_id;
      return presentBatch(await createBatch(voucher, 'import', params, requested, context));
    }) satisfies OperationHandler<typeof voucherCodeImport>,

    export: (async (input, context) => {
      const environment = environmentOf(context);
      const voucher = await findVoucher(environment.id, input.voucher_id, { field: 'voucher_id' });
      const now = deps.now();
      let batch: string | undefined;
      if (input.batch_id !== undefined)
        batch = (await findBatch(environment.id, input.batch_id)).id;
      const states = input.state ?? [];
      const rows = await db.execute<{ id: string }>(sql`
        select c.id from voucher_code c join voucher v on v.id = c.voucher_id
        where c.voucher_id = ${voucher.id}
          ${batch ? sql`and c.batch_id = ${batch}` : sql``}
          ${
            states.length > 0
              ? sql`and ${stateSql(now)} in (${sql.join(
                  states.map((state) => sql`${state}`),
                  sql`, `,
                )})`
              : sql``
          }
        order by c.created_at, c.id`);
      const ids = rows.rows.map((row) => row.id);
      const codes: CodeRow[] = [];
      for (let start = 0; start < ids.length; start += INSERT_CHUNK) {
        const slice = ids.slice(start, start + INSERT_CHUNK);
        codes.push(
          ...(await db
            .select()
            .from(schema.voucherCode)
            .where(sql`${schema.voucherCode.id} in (${inList(slice)})`)
            .orderBy(schema.voucherCode.created_at, schema.voucherCode.id)),
        );
      }
      const header = [
        'code',
        'state',
        'use_count',
        'max_uses',
        'assigned_email',
        'assigned_customer',
        'first_used_at',
        'last_used_at',
        'created_at',
        'batch_id',
      ];
      const lines = [header.join(',')];
      for (const row of codes) {
        const code = presentCode(row, voucher, now);
        lines.push(
          [
            code.code,
            code.state,
            code.use_count,
            code.max_uses,
            code.assigned_email,
            code.assigned_customer_id,
            code.first_used_at,
            code.last_used_at,
            code.created_at,
            code.batch_id,
          ]
            .map(csvCell)
            .join(','),
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'voucher_code.export',
        action: 'execute',
        resource: { type: 'voucher', id: voucher.id, display: voucher.name },
        after: { row_count: codes.length },
      });
      return {
        format: 'csv' as const,
        file_name: `voucher-codes-${vchId(voucher.id)}.csv`,
        row_count: codes.length,
        content: `${lines.join('\r\n')}\r\n`,
      };
    }) satisfies OperationHandler<typeof voucherCodeExport>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findCode(environment.id, input.id, true);
      const changes: Partial<typeof schema.voucherCode.$inferInsert> = {};
      if (input.is_active !== undefined && input.is_active !== current.is_active) {
        changes.is_active = input.is_active;
        changes.deactivated_at = input.is_active ? null : deps.now();
      }
      if (input.max_uses !== undefined) changes.max_uses = input.max_uses;
      if (input.starts_at !== undefined)
        changes.starts_at = input.starts_at === null ? null : new Date(input.starts_at);
      if (input.expires_at !== undefined)
        changes.expires_at = input.expires_at === null ? null : new Date(input.expires_at);
      const starts = changes.starts_at === undefined ? current.starts_at : changes.starts_at;
      const expires = changes.expires_at === undefined ? current.expires_at : changes.expires_at;
      if (starts && expires && expires.getTime() <= starts.getTime())
        throw invalid('expires_at', 'must_be_after_starts_at');
      if (input.assigned_customer_id !== undefined) {
        if (input.assigned_customer_id === null) changes.assigned_customer_id = null;
        else {
          const id = decodePublicId('cus', input.assigned_customer_id);
          if (id === undefined) throw invalid('assigned_customer_id', 'invalid_id');
          changes.assigned_customer_id = id;
        }
      }
      if (input.assigned_email !== undefined)
        changes.assigned_email =
          input.assigned_email === null ? null : normalizeEmail(input.assigned_email);
      if (input.metadata !== undefined) changes.metadata = input.metadata;
      let updated: CodeRow | undefined = current;
      if (Object.keys(changes).length > 0) {
        try {
          [updated] = await db
            .update(schema.voucherCode)
            .set({ ...changes, updated_at: deps.now() })
            .where(eq(schema.voucherCode.id, current.id))
            .returning();
        } catch (error) {
          throw constraintError(error, 'assigned_customer_id');
        }
        await writeAudit(deps.audit, context, {
          operation: 'voucher_code.update',
          action: 'update',
          resource: {
            type: 'voucher_code',
            id: current.id,
            display: current.code.toUpperCase(),
            parent: { type: 'voucher', id: current.voucher_id },
          },
          before: current,
          after: updated ?? null,
        });
      }
      const voucher = (await vouchersOf([current.voucher_id])).get(current.voucher_id);
      return presentCode(updated as CodeRow, voucher as VoucherRow, deps.now());
    }) satisfies OperationHandler<typeof voucherCodeUpdate>,

    bulkDeactivate: (async (input, context) => {
      const environment = environmentOf(context);
      const { rows, missing } = await bulkTargets(environment.id, input);
      const now = deps.now();
      const ids = rows.filter((row) => row.is_active).map((row) => row.id);
      for (let start = 0; start < ids.length; start += INSERT_CHUNK) {
        await db
          .update(schema.voucherCode)
          .set({ is_active: false, deactivated_at: now, updated_at: now })
          .where(
            sql`${schema.voucherCode.id} in (${inList(ids.slice(start, start + INSERT_CHUNK))})`,
          );
      }
      await writeAudit(deps.audit, context, {
        operation: 'voucher_code.bulk_deactivate',
        action: 'update',
        resource: { type: 'voucher_code', id: rows[0]?.voucher_id ?? environment.id },
        after: { count: rows.length },
      });
      return {
        results:
          input.batch_id !== undefined
            ? []
            : inInputOrder(input.ids ?? [], [
                ...rows.map((row) => ({ id: vccId(row.id), ok: true })),
                ...missing.map((id) => ({ id, ok: false, error: { code: 'NOT_FOUND' } })),
              ]),
        count: rows.length,
      };
    }) satisfies OperationHandler<typeof voucherCodeBulkDeactivate>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      const { rows, missing } = await bulkTargets(environment.id, input);
      const used = new Set<string>();
      if (rows.length > 0) {
        const ids = rows.map((row) => row.id);
        for (let start = 0; start < ids.length; start += INSERT_CHUNK) {
          const found = await db.execute<{ id: string }>(sql`
            select distinct voucher_code_id as id from voucher_redemption
            where voucher_code_id in (${inList(ids.slice(start, start + INSERT_CHUNK))})`);
          for (const row of found.rows) used.add(row.id);
        }
        for (const row of rows) if (row.use_count > 0) used.add(row.id);
      }
      const deletable = rows.filter((row) => !used.has(row.id));
      for (let start = 0; start < deletable.length; start += INSERT_CHUNK) {
        await db
          .delete(schema.voucherCode)
          .where(
            sql`${schema.voucherCode.id} in (${inList(
              deletable.slice(start, start + INSERT_CHUNK).map((row) => row.id),
            )})`,
          );
      }
      const byVoucher = new Map<string, CodeRow[]>();
      for (const row of deletable)
        byVoucher.set(row.voucher_id, [...(byVoucher.get(row.voucher_id) ?? []), row]);
      for (const [voucherId, codes] of byVoucher) {
        await writeAudit(deps.audit, context, {
          operation: 'voucher_code.bulk_delete',
          action: 'delete',
          resource: { type: 'voucher', id: voucherId },
          before: {
            codes: codes.slice(0, 100).map((row) => row.code.toUpperCase()),
            count: codes.length,
          },
        });
        await emit(context, 'voucher.codes_deleted', voucherId, {
          voucher_id: vchId(voucherId),
          count: codes.length,
          code_ids: codes.slice(0, 100).map((row) => vccId(row.id)),
        });
      }
      const blocked = rows.filter((row) => used.has(row.id));
      return {
        results:
          input.batch_id !== undefined
            ? blocked.map((row) => ({
                id: vccId(row.id),
                ok: false,
                error: { code: 'DEPENDENCY' },
              }))
            : inInputOrder(input.ids ?? [], [
                ...rows.map((row) =>
                  used.has(row.id)
                    ? { id: vccId(row.id), ok: false, error: { code: 'DEPENDENCY' } }
                    : { id: vccId(row.id), ok: true },
                ),
                ...missing.map((id) => ({ id, ok: false, error: { code: 'NOT_FOUND' } })),
              ]),
        count: deletable.length,
      };
    }) satisfies OperationHandler<typeof voucherCodeBulkDelete>,

    batchGet: (async (input, context) => {
      const environment = environmentOf(context);
      return presentBatch(await findBatch(environment.id, input.id));
    }) satisfies OperationHandler<typeof discountCodeBatchGet>,

    batchList: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, BATCH_LIST_SPEC);
      const cursorQuery = {
        op: 'discount_code_batch.list',
        filter: input.filter ?? null,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const base = sql`environment_id = ${environment.id} and target = 'voucher_code' and ${predicateToSql(list.filter, BATCH_FILTERS)}`;
      const found = await db.execute<{ id: string }>(sql`
        select id, created_at from discount_code_batch
        where ${base} and ${after ? keysetWhere(list.sort, after, BATCH_SORT) : sql`true`}
        order by ${orderBy(list.sort, BATCH_SORT)} limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.discountCodeBatch)
              .where(sql`${schema.discountCodeBatch.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from discount_code_batch where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: ids
          .map((id) => byId.get(id))
          .filter((row): row is BatchRow => row !== undefined)
          .map(presentBatch),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof discountCodeBatchList>,

    batchCancel: (async (input, context) => {
      const environment = environmentOf(context);
      const batch = await findBatch(environment.id, input.id, true);
      if (batch.status !== 'pending') {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: batch.status, operation: 'cancel' },
        });
      }
      const [updated] = await db
        .update(schema.discountCodeBatch)
        .set({ status: 'cancelled', completed_at: deps.now(), updated_at: deps.now() })
        .where(eq(schema.discountCodeBatch.id, batch.id))
        .returning();
      await writeAudit(deps.audit, context, {
        operation: 'discount_code_batch.cancel',
        action: 'update',
        resource: { type: 'discount_code_batch', id: batch.id },
        before: { status: batch.status },
        after: { status: 'cancelled' },
      });
      return presentBatch(updated as BatchRow);
    }) satisfies OperationHandler<typeof discountCodeBatchCancel>,
  };
}
