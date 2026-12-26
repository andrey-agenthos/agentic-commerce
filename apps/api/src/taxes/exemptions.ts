import { randomUUID } from 'node:crypto';
import {
  ApiError,
  decodePublicId,
  encodePublicId,
  type taxExemptionApprove,
  type taxExemptionCreate,
  type taxExemptionGet,
  type taxExemptionList,
  type taxExemptionListMine,
  type TaxExemption,
  type taxExemptionReject,
  type taxExemptionRevoke,
  type taxExemptionSubmit,
  type taxExemptionUpdate,
} from '@commerce/contracts';
import { db, runCrossEnv, runInScope, schema, sql } from '@commerce/db';
import { emitEvent } from '@commerce/events';
import {
  actorOf,
  diffFields,
  environmentOf,
  notFound,
  writeAudit,
  type EventContext,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import type { Exemption } from './engine/engine.js';
import { registerUsageEntity, syncAssetUsages } from '../media/usages.js';
import { taxConfiguration } from './channel-tax.js';
import { invalid } from './errors.js';
import type { TaxesDependencies } from './ports.js';

// F12 §5.5, §7.1, BR-F12-30..33 (slice F12.5): tax exemptions of customers and customer groups.
// `exemptionMatcher` picks the exemption that applies to a line (customer's own before its groups',
// oldest first); the engine turns it into scheme `exempt` (or `reverse_charge` for that kind).
// The nightly job `taxes.exemption_expiry` expires them and warns 30 and 7 days ahead.

export type TaxExemptionRow = typeof schema.taxExemption.$inferSelect;
type Insert = typeof schema.taxExemption.$inferInsert;

export const TAXES_EXEMPTION_EXPIRY_JOB = 'taxes.exemption_expiry';
const WARN_DAYS = [30, 7] as const;
const txe = (id: string) => encodePublicId('txe', id);

/** The groups of a customer (F14 membership), raw ids. */
export interface CustomerGroupsOf {
  groupsOf(customerId: string): Promise<string[]>;
}

export type ExemptionMatcher = {
  /** Raw id of the first exemption that applied to any line, for `tax_exemption_id`. */
  readonly used: () => string | null;
  exemptionFor: (taxClassId: string | null, shipping: boolean) => Exemption | null;
};

const NO_MATCH: ExemptionMatcher = { used: () => null, exemptionFor: () => null };

/**
 * BR-F12-30: active exemptions of the customer and its groups valid on the tax point for the
 * destination country and subdivision. Lines then match by tax class; the shipping needs
 * `applies_to_shipping`.
 */
export async function exemptionMatcher(
  customerId: string | null,
  groups: CustomerGroupsOf,
  address: { country: string; country_area: string | null },
  taxPoint: string,
): Promise<ExemptionMatcher> {
  if (customerId === null) return NO_MATCH;
  const groupIds = await groups.groupsOf(customerId);
  const groupList =
    groupIds.length === 0
      ? sql`false`
      : sql`${schema.taxExemption.customer_group_id} in (${sql.join(
          groupIds.map((id) => sql`${id}::uuid`),
          sql`, `,
        )})`;
  const t = schema.taxExemption;
  const rows = await db
    .select()
    .from(t)
    .where(
      sql`${t.status} = 'active' and ${t.valid_from} <= ${taxPoint}::date
        and (${t.valid_until} is null or ${t.valid_until} >= ${taxPoint}::date)
        and (${t.customer_id} = ${customerId} or ${groupList})
        and (cardinality(${t.countries}) = 0 or ${address.country} = any(${t.countries}))
        and (cardinality(${t.subdivisions}) = 0
          or ${address.country_area ?? ''} = any(${t.subdivisions}))`,
    )
    .orderBy(sql`${t.subject_type} = 'customer' desc`, t.created_at, t.id);
  if (rows.length === 0) return NO_MATCH;
  let used: string | null = null;
  return {
    used: () => used,
    exemptionFor: (taxClassId, shipping) => {
      const row = rows.find((candidate) =>
        shipping
          ? candidate.applies_to_shipping
          : candidate.tax_class_ids.length === 0 ||
            (taxClassId !== null && candidate.tax_class_ids.includes(taxClassId)),
      );
      if (!row) return null;
      used ??= row.id;
      return {
        kind: row.kind,
        detail: {
          id: txe(row.id),
          reason: row.reason,
          certificate_number: row.certificate_number,
          tax_app_exemption_code: row.tax_app_exemption_code,
          countries: row.countries,
          subdivisions: row.subdivisions,
        },
      };
    },
  };
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());

export function presentExemption(row: TaxExemptionRow): TaxExemption {
  return {
    id: txe(row.id),
    subject_type: row.subject_type,
    customer_id: row.customer_id === null ? null : encodePublicId('cus', row.customer_id),
    customer_group_id:
      row.customer_group_id === null ? null : encodePublicId('cgr', row.customer_group_id),
    kind: row.kind,
    reason: row.reason,
    reason_note: row.reason_note,
    certificate_number: row.certificate_number,
    certificate_asset_id:
      row.certificate_asset_id === null ? null : encodePublicId('ast', row.certificate_asset_id),
    issuing_country: row.issuing_country,
    issuing_subdivision: row.issuing_subdivision,
    countries: row.countries,
    subdivisions: row.subdivisions,
    tax_class_ids: row.tax_class_ids.map((id) => encodePublicId('txc', id)),
    applies_to_shipping: row.applies_to_shipping,
    valid_from: row.valid_from,
    valid_until: row.valid_until,
    status: row.status,
    tax_app_exemption_code: row.tax_app_exemption_code,
    reviewed_at: iso(row.reviewed_at),
    rejection_reason: row.rejection_reason,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const today = (now: Date) => now.toISOString().slice(0, 10);

function decode(prefix: string, ref: string, field: string): string {
  const id = decodePublicId(prefix, ref);
  if (id === undefined) throw invalid(field, 'Not an id of this kind.');
  return id;
}

async function classIds(refs: readonly string[]): Promise<string[]> {
  if (refs.length === 0) return [];
  const ids = refs.map((ref, index) => decode('txc', ref, `tax_class_ids[${String(index)}]`));
  const found = await db
    .select({ id: schema.taxClass.id })
    .from(schema.taxClass)
    .where(
      sql`${schema.taxClass.id} in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`,
    );
  const known = new Set(found.map((row) => row.id));
  const missing = ids.findIndex((id) => !known.has(id));
  if (missing >= 0) throw invalid(`tax_class_ids[${String(missing)}]`, 'Unknown tax class.');
  return [...new Set(ids)];
}

type CertificateInput = {
  reason?: TaxExemptionRow['reason'] | undefined;
  reason_note?: string | null | undefined;
  certificate_number?: string | null | undefined;
  certificate_asset_id?: string | null | undefined;
  issuing_country?: string | null | undefined;
  issuing_subdivision?: string | null | undefined;
  countries?: string[] | undefined;
  subdivisions?: string[] | undefined;
  valid_from?: string | undefined;
  valid_until?: string | null | undefined;
};

/** Writable certificate fields of an input, decoded; undefined keeps the stored value. */
function certificateValues(input: CertificateInput): Partial<Insert> {
  const out: Partial<Insert> = {};
  if (input.reason !== undefined) out.reason = input.reason;
  if (input.reason_note !== undefined) out.reason_note = input.reason_note;
  if (input.certificate_number !== undefined) out.certificate_number = input.certificate_number;
  if (input.certificate_asset_id !== undefined) {
    out.certificate_asset_id =
      input.certificate_asset_id === null
        ? null
        : decode('ast', input.certificate_asset_id, 'certificate_asset_id');
  }
  if (input.issuing_country !== undefined) out.issuing_country = input.issuing_country;
  if (input.issuing_subdivision !== undefined) out.issuing_subdivision = input.issuing_subdivision;
  if (input.countries !== undefined) out.countries = [...new Set(input.countries)];
  if (input.subdivisions !== undefined) out.subdivisions = [...new Set(input.subdivisions)];
  if (input.valid_from !== undefined) out.valid_from = input.valid_from;
  if (input.valid_until !== undefined) out.valid_until = input.valid_until;
  return out;
}

registerUsageEntity('tax_exemption', {
  prefix: 'txe',
  owner: 'F12',
  detachable: false,
  privateOnly: true,
});

/** The certificate is a live asset, and stays in the library while the exemption names it (F09 §8.9). */
async function recordCertificate(row: TaxExemptionRow): Promise<void> {
  try {
    await syncAssetUsages({
      entityType: 'tax_exemption',
      entityId: row.id,
      field: 'certificate',
      refs: row.certificate_asset_id === null ? [] : [{ assetId: row.certificate_asset_id }],
      isStorefrontVisible: false,
    });
  } catch (error) {
    const first = error instanceof ApiError ? error.items[0] : undefined;
    if (!(error instanceof ApiError) || first?.code.startsWith('ASSET_') !== true) throw error;
    throw new ApiError(
      {
        code: first.code,
        field: 'certificate_asset_id',
        message: first.message,
        messageKey: first.message_key,
      },
      { status: error.status },
    );
  }
}

/** Cross-field rules the database also enforces, reported per field. */
function check(row: {
  reason: string;
  reason_note: string | null;
  valid_from: string;
  valid_until: string | null;
  subdivisions: readonly string[];
  countries: readonly string[];
}) {
  if (row.reason === 'other' && row.reason_note === null) {
    throw invalid('reason_note', 'A note is required for reason other.', 'REQUIRED');
  }
  if (row.valid_until !== null && row.valid_until < row.valid_from) {
    throw invalid('valid_until', 'Must not be before valid_from.');
  }
  const outside = row.subdivisions.findIndex(
    (code) => row.countries.length > 0 && !row.countries.includes(code.slice(0, 2)),
  );
  if (outside >= 0) {
    throw invalid(`subdivisions[${String(outside)}]`, 'Not in one of the listed countries.');
  }
}

/** A foreign key violation on the subject or issuing country, as a field error. */
function foreignKeyError(error: unknown): ApiError | null {
  let current: unknown = error;
  while (current && typeof current === 'object') {
    const record = current as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (record.code === '23503' && typeof record.constraint === 'string') {
      if (record.constraint.includes('customer_group')) {
        return invalid('customer_group_id', 'Unknown customer group.');
      }
      if (record.constraint.includes('customer_id')) {
        return invalid('customer_id', 'Unknown customer.');
      }
      if (record.constraint.includes('issuing_country')) {
        return invalid('issuing_country', 'Unknown country.');
      }
    }
    current = record.cause;
  }
  return null;
}

const FIELDS = [
  'kind',
  'reason',
  'reason_note',
  'certificate_number',
  'certificate_asset_id',
  'issuing_country',
  'issuing_subdivision',
  'countries',
  'subdivisions',
  'tax_class_ids',
  'applies_to_shipping',
  'valid_from',
  'valid_until',
  'status',
  'tax_app_exemption_code',
  'rejection_reason',
] as const;

export async function announceExemption(
  context: EventContext,
  type: string,
  row: TaxExemptionRow,
  extra: { changed_fields?: string[]; days_left?: number } = {},
): Promise<void> {
  await emitEvent({
    type,
    subject: { id: row.id },
    data: {
      id: txe(row.id),
      subject_type: row.subject_type,
      customer_id: row.customer_id === null ? null : encodePublicId('cus', row.customer_id),
      customer_group_id:
        row.customer_group_id === null ? null : encodePublicId('cgr', row.customer_group_id),
      status: row.status,
      reason: row.reason,
      valid_until: row.valid_until,
      ...extra,
    },
    actor: actorOf(context),
    ...(context.via ? { actorVia: context.via } : {}),
    correlationId: context.requestId,
  });
}

export function exemptionHandlers(deps: TaxesDependencies) {
  const audit = (
    context: OperationContext,
    operation: string,
    action: 'create' | 'update',
    row: TaxExemptionRow,
    before: TaxExemptionRow | null,
  ) =>
    writeAudit(deps.audit, context, {
      operation,
      action,
      resource: {
        type: 'tax_exemption',
        id: row.id,
        display: row.certificate_number ?? row.reason,
      },
      before,
      after: row,
    });

  async function load(ref: string, lock = false): Promise<TaxExemptionRow> {
    const id = decodePublicId('txe', ref);
    if (id === undefined) throw notFound('id');
    const query = db
      .select()
      .from(schema.taxExemption)
      .where(sql`${schema.taxExemption.id} = ${id}`)
      .limit(1);
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound('id');
    return row;
  }

  async function insert(context: OperationContext, values: Insert): Promise<TaxExemptionRow> {
    const environment = environmentOf(context);
    const actor = actorOf(context);
    try {
      const [row] = await db
        .insert(schema.taxExemption)
        .values({
          ...values,
          environment_id: environment.id,
          created_by_type: actor.type,
          created_by_id: actor.id,
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .returning();
      const saved = row as TaxExemptionRow;
      await recordCertificate(saved);
      return saved;
    } catch (error) {
      throw foreignKeyError(error) ?? error;
    }
  }

  const list: OperationHandler<typeof taxExemptionList> = async (input) => {
    const t = schema.taxExemption;
    const where = [sql`true`];
    if (input.status?.length) {
      where.push(
        sql`${t.status} in (${sql.join(
          input.status.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      );
    }
    if (input.reason?.length) {
      where.push(
        sql`${t.reason} in (${sql.join(
          input.reason.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      );
    }
    if (input.kind) where.push(sql`${t.kind} = ${input.kind}`);
    if (input.subject_type) where.push(sql`${t.subject_type} = ${input.subject_type}`);
    if (input.customer_id) {
      where.push(sql`${t.customer_id} = ${decode('cus', input.customer_id, 'customer_id')}`);
    }
    if (input.customer_group_id) {
      const group = decode('cgr', input.customer_group_id, 'customer_group_id');
      where.push(sql`${t.customer_group_id} = ${group}`);
    }
    if (input.expiring_within_days !== undefined) {
      where.push(sql`${t.status} = 'active' and ${t.valid_until} is not null
        and ${t.valid_until} <= current_date + ${input.expiring_within_days}::int`);
    }
    const rows = await db
      .select()
      .from(t)
      .where(sql.join(where, sql` and `))
      .orderBy(sql`${t.created_at} desc`, sql`${t.id} desc`)
      .limit(500);
    return { items: rows.map(presentExemption) };
  };

  const get: OperationHandler<typeof taxExemptionGet> = async (input) =>
    presentExemption(await load(input.id));

  const create: OperationHandler<typeof taxExemptionCreate> = async (input, context) => {
    const customer =
      input.subject_type === 'customer'
        ? decode('cus', input.customer_id ?? '', 'customer_id')
        : null;
    const group =
      input.subject_type === 'customer_group'
        ? decode('cgr', input.customer_group_id ?? '', 'customer_group_id')
        : null;
    if (input.subject_type === 'customer' && input.customer_group_id !== undefined) {
      throw invalid('customer_group_id', 'Only customer_id goes with subject customer.');
    }
    if (input.subject_type === 'customer_group' && input.customer_id !== undefined) {
      throw invalid('customer_id', 'Only customer_group_id goes with subject customer_group.');
    }
    const certificate = certificateValues(input);
    const values: Insert = {
      subject_type: input.subject_type,
      customer_id: customer,
      customer_group_id: group,
      reason: input.reason,
      ...certificate,
      kind: input.kind ?? 'exempt',
      tax_class_ids: await classIds(input.tax_class_ids ?? []),
      applies_to_shipping: input.applies_to_shipping ?? true,
      tax_app_exemption_code: input.tax_app_exemption_code ?? null,
      metadata: input.metadata ?? {},
      status: 'active',
      valid_from: certificate.valid_from ?? today(new Date()),
    };
    check({
      reason: values.reason,
      reason_note: values.reason_note ?? null,
      valid_from: values.valid_from as string,
      valid_until: values.valid_until ?? null,
      subdivisions: values.subdivisions ?? [],
      countries: values.countries ?? [],
    });
    const row = await insert(context, values);
    await announceExemption(context, 'tax_exemption.created', row);
    await audit(context, 'tax_exemption.create', 'create', row, null);
    return presentExemption(row);
  };

  const update: OperationHandler<typeof taxExemptionUpdate> = async (input, context) => {
    const before = await load(input.id, true);
    if (input.expected_version !== undefined && input.expected_version !== before.version) {
      throw new ApiError(
        { code: 'VERSION_CONFLICT', details: { current_version: before.version } },
        { status: 409 },
      );
    }
    if (before.status === 'rejected' || before.status === 'revoked') {
      throw new ApiError(
        { code: 'STATE_TRANSITION', details: { from: before.status, to: 'updated' } },
        { status: 409 },
      );
    }
    const changes: Partial<Insert> = certificateValues(input);
    if (input.kind !== undefined) changes.kind = input.kind;
    if (input.tax_class_ids !== undefined)
      changes.tax_class_ids = await classIds(input.tax_class_ids);
    if (input.applies_to_shipping !== undefined) {
      changes.applies_to_shipping = input.applies_to_shipping;
    }
    if (input.tax_app_exemption_code !== undefined) {
      changes.tax_app_exemption_code = input.tax_app_exemption_code;
    }
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    const merged = {
      reason: changes.reason ?? before.reason,
      reason_note: changes.reason_note === undefined ? before.reason_note : changes.reason_note,
      valid_from: changes.valid_from ?? before.valid_from,
      valid_until: changes.valid_until === undefined ? before.valid_until : changes.valid_until,
      subdivisions: changes.subdivisions ?? before.subdivisions,
      countries: changes.countries ?? before.countries,
    };
    check(merged);
    // §7.1: extending valid_until of an expired exemption makes it active again.
    const now = today(new Date());
    if (before.status === 'expired' && merged.valid_until !== null && merged.valid_until >= now) {
      changes.status = 'active';
    }
    const actor = actorOf(context);
    let row: TaxExemptionRow;
    try {
      [row] = (await db
        .update(schema.taxExemption)
        .set({
          ...changes,
          version: sql`${schema.taxExemption.version} + 1`,
          updated_at: new Date(),
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.taxExemption.id} = ${before.id}`)
        .returning()) as [TaxExemptionRow];
    } catch (error) {
      throw foreignKeyError(error) ?? error;
    }
    if (input.certificate_asset_id !== undefined) await recordCertificate(row);
    const changed = Object.keys(diffFields(before, row, FIELDS));
    await announceExemption(context, 'tax_exemption.updated', row, { changed_fields: changed });
    await audit(context, 'tax_exemption.update', 'update', row, before);
    return presentExemption(row);
  };

  function transition(
    verb: 'approve' | 'reject' | 'revoke',
    from: TaxExemptionRow['status'],
    to: TaxExemptionRow['status'],
  ) {
    return async (
      input: { id: string; reason?: string | null | undefined },
      context: OperationContext,
    ) => {
      const before = await load(input.id, true);
      if (before.status !== from) {
        throw new ApiError(
          { code: 'STATE_TRANSITION', details: { from: before.status, to } },
          { status: 409 },
        );
      }
      if (verb === 'reject' && !input.reason) {
        throw invalid('reason', 'A reason is required to reject.', 'REQUIRED');
      }
      const actor = actorOf(context);
      const reviewed =
        verb === 'revoke'
          ? {}
          : { reviewed_by_type: actor.type, reviewed_by_id: actor.id, reviewed_at: new Date() };
      const [row] = (await db
        .update(schema.taxExemption)
        .set({
          status: to,
          ...reviewed,
          ...(verb === 'reject' ? { rejection_reason: input.reason ?? null } : {}),
          version: sql`${schema.taxExemption.version} + 1`,
          updated_at: new Date(),
          updated_by_type: actor.type,
          updated_by_id: actor.id,
        })
        .where(sql`${schema.taxExemption.id} = ${before.id}`)
        .returning()) as [TaxExemptionRow];
      const event = { approve: 'approved', reject: 'rejected', revoke: 'revoked' }[verb];
      await announceExemption(context, `tax_exemption.${event}`, row);
      await audit(context, `tax_exemption.${verb}`, 'update', row, before);
      return presentExemption(row);
    };
  }

  const approve: OperationHandler<typeof taxExemptionApprove> = transition(
    'approve',
    'pending_review',
    'active',
  );
  const reject: OperationHandler<typeof taxExemptionReject> = transition(
    'reject',
    'pending_review',
    'rejected',
  );
  const revoke: OperationHandler<typeof taxExemptionRevoke> = transition(
    'revoke',
    'active',
    'revoked',
  );

  function shopperOf(context: OperationContext): string {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'CUSTOMER_TOKEN_INVALID' }, { status: 401 });
    return shopper.customerId;
  }

  const submit: OperationHandler<typeof taxExemptionSubmit> = async (input, context) => {
    const customer = shopperOf(context);
    const settings = await taxConfiguration();
    const certificate = certificateValues(input);
    const values: Insert = {
      subject_type: 'customer',
      customer_id: customer,
      reason: input.reason,
      ...certificate,
      valid_from: certificate.valid_from ?? today(new Date()),
      // BR-F12-32: customer-submitted certificates wait for review when the store requires it.
      status: settings.exemption_requires_review ? 'pending_review' : 'active',
    };
    check({
      reason: values.reason,
      reason_note: values.reason_note ?? null,
      valid_from: values.valid_from as string,
      valid_until: values.valid_until ?? null,
      subdivisions: values.subdivisions ?? [],
      countries: values.countries ?? [],
    });
    const row = await insert(context, values);
    await announceExemption(context, 'tax_exemption.created', row);
    await audit(context, 'tax_exemption.submit', 'create', row, null);
    return presentExemption(row);
  };

  const listMine: OperationHandler<typeof taxExemptionListMine> = async (_input, context) => {
    const customer = shopperOf(context);
    const rows = await db
      .select()
      .from(schema.taxExemption)
      .where(sql`${schema.taxExemption.customer_id} = ${customer}`)
      .orderBy(sql`${schema.taxExemption.created_at} desc`);
    return { items: rows.map(presentExemption) };
  };

  return { list, get, create, update, approve, reject, revoke, submit, listMine };
}

const systemContext = (): EventContext => ({
  requestId: `req_${randomUUID()}`,
  principal: { actor: { type: 'system', id: null } },
});

/**
 * BR-F12-33, the nightly job: active exemptions past `valid_until` become expired
 * (`tax_exemption.expired`); those ending in exactly 30 or 7 days get `tax_exemption.expiring`.
 */
export async function exemptionExpiryTick(now: Date = new Date()): Promise<number> {
  const day = today(now);
  const due = await runCrossEnv('tax_exemption_expiry', async () => {
    const rows = await db.execute<{ environment_id: string; organization_id: string }>(
      sql`select distinct x.environment_id, e.organization_id
        from tax_exemption x join environment e on e.id = x.environment_id
        where x.status = 'active' and x.valid_until is not null
          and (x.valid_until < ${day}::date
            or x.valid_until in (${day}::date + 30, ${day}::date + 7))`,
    );
    return rows.rows;
  });
  let changed = 0;
  for (const env of due) {
    const scope = { environmentId: env.environment_id, organizationId: env.organization_id };
    changed += await runInScope({ kind: 'environment', ...scope }, () =>
      db.transaction(async () => {
        const context = systemContext();
        const expired = await db
          .update(schema.taxExemption)
          .set({
            status: 'expired',
            version: sql`${schema.taxExemption.version} + 1`,
            updated_at: now,
            updated_by_type: 'system',
            updated_by_id: null,
          })
          .where(
            sql`${schema.taxExemption.status} = 'active'
              and ${schema.taxExemption.valid_until} < ${day}::date`,
          )
          .returning();
        for (const row of expired) await announceExemption(context, 'tax_exemption.expired', row);
        let warned = 0;
        for (const days of WARN_DAYS) {
          const ending = await db
            .select()
            .from(schema.taxExemption)
            .where(
              sql`${schema.taxExemption.status} = 'active'
                and ${schema.taxExemption.valid_until} = ${day}::date + ${days}::int`,
            );
          for (const row of ending) {
            await announceExemption(context, 'tax_exemption.expiring', row, { days_left: days });
          }
          warned += ending.length;
        }
        return expired.length + warned;
      }),
    );
  }
  return changed;
}
