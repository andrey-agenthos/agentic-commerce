import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  resolveList,
  type Customer,
  type ListSpec,
  type customerBulkDelete,
  type customerBulkSetStatus,
  type customerBulkUpdate,
  type customerCreate,
  type customerDelete,
  type customerDisable,
  type customerEnable,
  type customerGet,
  type customerList,
  type customerMetadataUpdate,
  type customerRestore,
  type customerTimeline,
  type customerUpdate,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { insertAddress, cleanAddress } from './address-core.js';
import { refreshMemberships } from './groups.js';
import {
  actorColumns,
  assertEditable,
  findCustomer,
  recordTimeline,
  uniqueViolation,
} from './lookup.js';
import type { CustomerDependencies } from './ports.js';
import { revokeAllWithEvent } from './shopper-sessions.js';
import { cus, customerSnapshot, presentCustomers } from './present.js';
import {
  checkBirthDate,
  normalizeEmail,
  normalizePhone,
  normalizeTags,
  normalizeVatId,
  textOrNull,
} from './rules.js';

// F14 §9.2 customers (slice F14.1): CRUD, status, soft delete and restore, metadata, timeline.

type CustomerRow = schema.CustomerRow;
type CreateInput = Parameters<OperationHandler<typeof customerCreate>>[0];
type UpdateInput = Parameters<OperationHandler<typeof customerUpdate>>[0];
type Insert = typeof schema.customer.$inferInsert;

/** Days a deleted customer stays restorable when `erase_after_days` is not given. */
export const DEFAULT_ERASE_AFTER_DAYS = 30;
const MAX_METADATA_KEYS = 50;
const MAX_METADATA_BYTES = 8192;

export const CUSTOMER_CHANGE_FIELDS = [
  'email',
  'first_name',
  'last_name',
  'phone',
  'locale',
  'birth_date',
  'gender',
  'company_name',
  'vat_id',
  'note',
  'tags',
  'external_reference',
  'signup_channel_id',
  'metadata',
  'status',
  'disabled_reason',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    is_guest_profile: ['eq'],
    is_email_confirmed: ['eq'],
    orders_count: ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'between'],
    ltv_amount: ['eq', 'lt', 'lte', 'gt', 'gte', 'between'],
    aov_amount: ['eq', 'lt', 'lte', 'gt', 'gte', 'between'],
    last_order_at: ['lt', 'lte', 'gt', 'gte', 'between'],
    first_order_at: ['lt', 'lte', 'gt', 'gte', 'between'],
    last_login_at: ['lt', 'lte', 'gt', 'gte', 'between'],
    locale: ['eq', 'neq', 'in', 'nin'],
    signup_channel_id: ['eq', 'in'],
    rfm_segment: ['eq', 'in', 'nin'],
    source: ['eq', 'in', 'nin'],
    company_name: ['eq', 'contains', 'starts_with'],
    vat_id: ['eq'],
  },
  sortable: [
    'email',
    'name',
    'created_at',
    'last_order_at',
    'orders_count',
    'ltv',
    'last_login_at',
  ],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const NAME_EXPR = sql`lower(coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), email::text))`;
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  email: sql`email`,
  name: NAME_EXPR,
  created_at: sql`created_at`,
  last_order_at: sql`last_order_at`,
  orders_count: sql`orders_count`,
  ltv: sql`ltv_amount`,
  last_login_at: sql`last_login_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'cus' },
  external_reference: { expr: sql`external_reference`, type: 'text' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  updated_at: { expr: sql`updated_at`, type: 'timestamp' },
  is_guest_profile: { expr: sql`is_guest_profile`, type: 'boolean' },
  is_email_confirmed: { expr: sql`is_email_confirmed`, type: 'boolean' },
  orders_count: { expr: sql`orders_count`, type: 'number' },
  ltv_amount: { expr: sql`ltv_amount`, type: 'number' },
  aov_amount: { expr: sql`aov_amount`, type: 'number' },
  last_order_at: { expr: sql`last_order_at`, type: 'timestamp' },
  first_order_at: { expr: sql`first_order_at`, type: 'timestamp' },
  last_login_at: { expr: sql`last_login_at`, type: 'timestamp' },
  locale: { expr: sql`locale`, type: 'text' },
  signup_channel_id: { expr: sql`signup_channel_id`, type: 'uuid', prefix: 'chn' },
  rfm_segment: { expr: sql`rfm_segment`, type: 'text' },
  source: { expr: sql`source`, type: 'text' },
  company_name: { expr: sql`company_name`, type: 'text' },
  vat_id: { expr: sql`vat_id`, type: 'text' },
};
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

function metadataLimits(value: Record<string, unknown>, field: string): void {
  if (
    Object.keys(value).length > MAX_METADATA_KEYS ||
    JSON.stringify(value).length > MAX_METADATA_BYTES
  ) {
    throw invalid(field, 'metadata_too_large');
  }
}

/** Sets keys; a `null` value deletes the key (`customer.metadata_update`). */
function patchMetadata(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const next = new Map(Object.entries(current));
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  return Object.fromEntries(next);
}

type ListInput = Parameters<OperationHandler<typeof customerList>>[0];

function listConditions(input: ListInput, search: string | undefined) {
  const statuses = input.status ?? ['active', 'disabled'];
  const parts = [
    sql`status in (${sql.join(
      statuses.map((s) => sql`${s}`),
      sql`, `,
    )})`,
  ];
  if (input.tags_any && input.tags_any.length > 0) {
    parts.push(
      sql`tags && ${sql.raw('ARRAY[')}${sql.join(
        input.tags_any.map((t) => sql`${t.trim().toLowerCase()}`),
        sql`, `,
      )}${sql.raw(']::text[]')}`,
    );
  }
  if (input.tags_none && input.tags_none.length > 0) {
    parts.push(
      sql`not (tags && ${sql.raw('ARRAY[')}${sql.join(
        input.tags_none.map((t) => sql`${t.trim().toLowerCase()}`),
        sql`, `,
      )}${sql.raw(']::text[]')})`,
    );
  }
  if (input.countries && input.countries.length > 0) {
    parts.push(sql`exists (select 1 from customer_address a where a.environment_id = customer.environment_id
      and a.customer_id = customer.id and a.country in (${sql.join(
        input.countries.map((c) => sql`${c.toUpperCase()}`),
        sql`, `,
      )}))`);
  }
  if (input.city) {
    parts.push(sql`exists (select 1 from customer_address a where a.environment_id = customer.environment_id
      and a.customer_id = customer.id and lower(a.city) = lower(${input.city}))`);
  }
  if (input.has_vat_id !== undefined) {
    parts.push(input.has_vat_id ? sql`vat_id is not null` : sql`vat_id is null`);
  }
  if (input.no_order_since_days !== undefined) {
    parts.push(
      sql`last_order_at is not null and last_order_at < now() - make_interval(days => ${input.no_order_since_days})`,
    );
  }
  if (search) {
    if (search.startsWith('@')) {
      parts.push(sql`email::text ilike ${`%${escapeLike(search)}`}`);
    } else {
      const like = `%${escapeLike(search)}%`;
      const digits = search.replaceAll(/[\s.\-()]/g, '');
      parts.push(sql`(email::text ilike ${like}
        or (coalesce(first_name, '') || ' ' || coalesce(last_name, '') || ' ' || coalesce(company_name, '')) ilike ${like}
        or coalesce(phone, '') like ${`%${escapeLike(digits)}%`}
        or coalesce(external_reference, '') ilike ${like})`);
    }
  }
  return sql.join(parts, sql` and `);
}

export function customerHandlers(deps: CustomerDependencies) {
  async function fieldColumns(
    input: CreateInput | UpdateInput,
    current: CustomerRow | undefined,
  ): Promise<Partial<Insert>> {
    const out: Partial<Insert> = {};
    if (input.first_name !== undefined) out.first_name = textOrNull(input.first_name);
    if (input.last_name !== undefined) out.last_name = textOrNull(input.last_name);
    if (input.phone !== undefined) {
      const phone = textOrNull(input.phone);
      out.phone = phone === null ? null : normalizePhone(phone);
      if (out.phone !== current?.phone) out.is_phone_confirmed = false;
    }
    if (input.locale !== undefined) {
      if (input.locale !== null && !(await deps.references.isEnvironmentLocale(input.locale))) {
        throw invalid('locale', 'locale_not_enabled');
      }
      out.locale = input.locale;
    }
    if (input.birth_date !== undefined) {
      out.birth_date = input.birth_date === null ? null : checkBirthDate(input.birth_date);
    }
    if (input.gender !== undefined) out.gender = input.gender;
    if (input.company_name !== undefined) out.company_name = textOrNull(input.company_name);
    if (input.vat_id !== undefined) {
      const vat = textOrNull(input.vat_id);
      out.vat_id = vat === null ? null : normalizeVatId(vat);
      // BR-F14-07: only F12/F24 set the status; a changed id is unvalidated again.
      if (out.vat_id !== current?.vat_id) {
        out.vat_id_status = 'unvalidated';
        out.vat_id_validated_at = null;
      }
    }
    if (input.note !== undefined) out.note = textOrNull(input.note);
    if (input.tags !== undefined) out.tags = normalizeTags(input.tags);
    if (input.external_reference !== undefined) out.external_reference = input.external_reference;
    if (input.signup_channel_id !== undefined) {
      if (input.signup_channel_id === null) out.signup_channel_id = null;
      else {
        const id = decodePublicId('chn', input.signup_channel_id);
        if (id === undefined || !(await deps.references.channelExists(id))) {
          throw invalid('signup_channel_id', 'unknown_channel');
        }
        out.signup_channel_id = id;
      }
    }
    if (input.metadata !== undefined) {
      metadataLimits(input.metadata, 'metadata');
      out.metadata = input.metadata;
    }
    if (input.private_metadata !== undefined) {
      metadataLimits(input.private_metadata, 'private_metadata');
      out.private_metadata = input.private_metadata;
    }
    return out;
  }

  async function createOne(input: CreateInput, context: OperationContext): Promise<CustomerRow> {
    const environment = environmentOf(context);
    const email = normalizeEmail(input.email);
    const fields = await fieldColumns(input, undefined);
    const source = context.principal.actor.type === 'user' ? 'admin' : 'api';
    let row: CustomerRow | undefined;
    try {
      [row] = await db
        .insert(schema.customer)
        .values({
          ...fields,
          id: newId(),
          environment_id: environment.id,
          email,
          source,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
          ...actorColumns(context),
        })
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'email');
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    let created = row;
    let billing: string | undefined;
    let shipping: string | undefined;
    for (const [index, address] of (input.addresses ?? []).entries()) {
      const clean = await cleanAddress(address, deps.references, `addresses[${String(index)}].`);
      const { row: addressRow } = await insertAddress(environment.id, row.id, clean, context);
      await recordTimeline(environment.id, row.id, 'address_added', context, {
        data: { address_id: addressRow.id },
      });
      if (address.set_default_billing) billing = addressRow.id;
      if (address.set_default_shipping) shipping = addressRow.id;
    }
    if (billing !== undefined || shipping !== undefined) {
      const [withDefaults] = await db
        .update(schema.customer)
        .set({
          ...(billing === undefined ? {} : { default_billing_address_id: billing }),
          ...(shipping === undefined ? {} : { default_shipping_address_id: shipping }),
        })
        .where(eq(schema.customer.id, row.id))
        .returning();
      if (withDefaults) created = withDefaults;
    }
    await recordTimeline(environment.id, created.id, 'account_created', context, {
      data: { source },
    });
    await writeAudit(deps.audit, context, {
      operation: 'customer.create',
      action: 'create',
      resource: { type: 'customer', id: created.id, display: created.email },
      after: created,
    });
    await emit(context, 'customer.created', created.id, await customerSnapshot(created));
    await refreshMemberships(context, [created.id], deps.now());
    return created;
  }

  /** Applies `changes` to an editable customer row: version, audit, timeline and events. */
  async function applyChange(
    current: CustomerRow,
    changes: Partial<Insert>,
    context: OperationContext,
    operation: string,
  ): Promise<CustomerRow> {
    const environment = environmentOf(context);
    let updated: CustomerRow | undefined;
    try {
      [updated] = await db
        .update(schema.customer)
        .set({ ...changes, version: sql`${schema.customer.version} + 1`, ...actorColumns(context) })
        .where(eq(schema.customer.id, current.id))
        .returning();
    } catch (error) {
      throw uniqueViolation(error, 'email');
    }
    if (!updated) throw notFound();
    await writeAudit(deps.audit, context, {
      operation,
      action: 'update',
      resource: { type: 'customer', id: updated.id, display: updated.email },
      before: current,
      after: updated,
    });
    const diff = diffFields(current, updated, CUSTOMER_CHANGE_FIELDS);
    if (diff['email']) {
      // 06 AU-26: the login follows the customer email; sessions end (BR-F14-23).
      await db
        .update(schema.customerLogin)
        .set({ email: updated.email })
        .where(eq(schema.customerLogin.customer_id, current.id));
      await revokeAllWithEvent(context, current.id, 'email_changed');
      await recordTimeline(environment.id, current.id, 'email_assigned', context, {
        data: { previous_email: current.email, new_email: updated.email },
      });
      await emit(context, 'customer.email_changed', current.id, {
        customer_id: cus(current.id),
        previous_email: current.email,
        new_email: updated.email,
      });
    }
    if (diff['first_name'] || diff['last_name']) {
      await recordTimeline(environment.id, current.id, 'name_assigned', context);
    }
    if (diff['phone']) await recordTimeline(environment.id, current.id, 'phone_changed', context);
    if (diff['tags']) {
      const before = new Set(current.tags);
      const after = new Set(updated.tags);
      const added = updated.tags.filter((tag) => !before.has(tag));
      const removed = current.tags.filter((tag) => !after.has(tag));
      for (const tag of added) {
        await recordTimeline(environment.id, current.id, 'tag_added', context, { data: { tag } });
      }
      for (const tag of removed) {
        await recordTimeline(environment.id, current.id, 'tag_removed', context, { data: { tag } });
      }
    }
    if (Object.keys(diff).length > 0) {
      await emit(context, 'customer.updated', current.id, await customerSnapshot(updated), diff);
      await refreshMemberships(context, [current.id], deps.now());
    }
    return updated;
  }

  async function updateOne(input: UpdateInput, context: OperationContext): Promise<CustomerRow> {
    const environment = environmentOf(context);
    const current = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
    assertEditable(current);
    assertExpectedVersion(current.version, input.expected_version);
    const changes = await fieldColumns(input, current);
    if (input.email !== undefined) {
      const email = normalizeEmail(input.email);
      if (email.toLowerCase() !== current.email.toLowerCase()) {
        changes.email = email;
        // The confirmation belongs to the old address.
        changes.is_email_confirmed = false;
        changes.email_confirmed_at = null;
      } else if (email !== current.email) {
        changes.email = email;
      }
    }
    return applyChange(current, changes, context, 'customer.update');
  }

  async function setStatus(
    ref: string,
    to: 'active' | 'disabled',
    reason: string | undefined,
    context: OperationContext,
  ): Promise<CustomerRow> {
    const environment = environmentOf(context);
    const current = await findCustomer(environment.id, ref, { lock: true, field: 'id' });
    const from = to === 'disabled' ? 'active' : 'disabled';
    if (current.status !== from) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: current.status, to },
      });
    }
    const updated = await applyChange(
      current,
      {
        status: to,
        disabled_reason: to === 'disabled' ? (textOrNull(reason) ?? 'unspecified') : null,
      },
      context,
      to === 'disabled' ? 'customer.disable' : 'customer.enable',
    );
    await recordTimeline(
      environment.id,
      current.id,
      to === 'disabled' ? 'account_disabled' : 'account_enabled',
      context,
      to === 'disabled' ? { data: { reason: updated.disabled_reason } } : {},
    );
    // BR-F14-05: a disabled customer is signed out everywhere at once.
    if (to === 'disabled') await revokeAllWithEvent(context, current.id, 'disabled');
    await emit(context, to === 'disabled' ? 'customer.disabled' : 'customer.enabled', current.id, {
      id: cus(current.id),
      reason: updated.disabled_reason,
    });
    return updated;
  }

  async function deleteOne(
    ref: string,
    eraseAfterDays: number | undefined,
    context: OperationContext,
  ): Promise<CustomerRow> {
    const environment = environmentOf(context);
    const current = await findCustomer(environment.id, ref, { lock: true, field: 'id' });
    assertEditable(current);
    const days = eraseAfterDays ?? DEFAULT_ERASE_AFTER_DAYS;
    const now = new Date();
    const scheduled = new Date(now.getTime() + days * 86_400_000);
    const [updated] = await db
      .update(schema.customer)
      .set({
        status: 'deleted',
        deleted_at: now,
        erasure_scheduled_for: scheduled,
        version: sql`${schema.customer.version} + 1`,
        ...actorColumns(context),
      })
      .where(eq(schema.customer.id, current.id))
      .returning();
    if (!updated) throw notFound();
    await revokeAllWithEvent(context, current.id, 'deleted');
    await recordTimeline(environment.id, current.id, 'account_deleted', context, {
      data: { erasure_scheduled_for: scheduled.toISOString() },
    });
    await writeAudit(deps.audit, context, {
      operation: 'customer.delete',
      action: 'delete',
      resource: { type: 'customer', id: current.id, display: current.email },
      before: current,
      after: updated,
      context: { erase_after_days: days },
    });
    await emit(context, 'customer.deleted', current.id, {
      id: cus(current.id),
      email: current.email,
      erasure_scheduled_for: scheduled.toISOString(),
    });
    return updated;
  }

  /** Runs `fn` per id in its own savepoint and collects failures (reject_failed_rows). */
  async function eachId(
    ids: readonly string[],
    fn: (id: string) => Promise<unknown>,
  ): Promise<{ done: number; errors: { id: string; code: string; message: string }[] }> {
    const errors: { id: string; code: string; message: string }[] = [];
    let done = 0;
    for (const id of new Set(ids)) {
      try {
        await db.transaction(() => fn(id));
        done += 1;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        const first = error.items[0];
        errors.push({ id, code: first?.code ?? 'INTERNAL', message: first?.message ?? '' });
      }
    }
    return { done, errors };
  }

  return {
    create: (async (input, context) => {
      const [out] = await presentCustomers([await createOne(input, context)]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerCreate>,

    update: (async (input, context) => {
      const [out] = await presentCustomers([await updateOne(input, context)]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerUpdate>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      const [out] = await presentCustomers([
        await findCustomer(environment.id, input.id, { field: 'id' }),
      ]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerGet>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'customer.list',
        search: list.search,
        filter: [
          input.filter ?? null,
          input.status ?? null,
          input.tags_any ?? null,
          input.tags_none ?? null,
          input.countries ?? null,
          input.city ?? null,
          input.has_vat_id ?? null,
          input.no_order_since_days ?? null,
        ],
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const conditions = listConditions(input, list.search);
      const found = await db.execute<Record<string, unknown> & { id: string }>(sql`
        select id, email, ${NAME_EXPR} as name, created_at, last_order_at, orders_count,
               ltv_amount as ltv, last_login_at
        from customer
        where environment_id = ${environment.id}
          and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${conditions}
          and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.customer)
              .where(
                sql`${schema.customer.id} in (${sql.join(
                  ids.map((id) => sql`${id}::uuid`),
                  sql`, `,
                )})`,
              );
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ordered = ids.flatMap((id) => {
        const row = byId.get(id);
        return row ? [row] : [];
      });
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from customer
            where environment_id = ${environment.id}
              and ${predicateToSql(list.filter, FILTER_COLUMNS)} and ${conditions}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: await presentCustomers(ordered),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof customerList>,

    bulkUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const add = input.add_tags ? normalizeTags(input.add_tags, 'add_tags') : [];
      const remove = new Set(
        input.remove_tags ? normalizeTags(input.remove_tags, 'remove_tags') : [],
      );
      if (
        input.locale !== undefined &&
        !(await deps.references.isEnvironmentLocale(input.locale))
      ) {
        throw invalid('locale', 'locale_not_enabled');
      }
      if (input.metadata !== undefined) metadataLimits(input.metadata, 'metadata');
      const { done, errors } = await eachId(input.ids, async (id) => {
        const current = await findCustomer(environment.id, id, { lock: true, field: 'ids' });
        assertEditable(current);
        const tags = [...new Set([...current.tags, ...add])].filter((tag) => !remove.has(tag));
        if (tags.length > 50) throw new ApiError({ code: 'TOO_MANY_ITEMS', field: 'tags' });
        await applyChange(
          current,
          {
            tags,
            ...(input.locale === undefined ? {} : { locale: input.locale }),
            ...(input.metadata === undefined
              ? {}
              : { metadata: { ...current.metadata, ...input.metadata } }),
          },
          context,
          'customer.bulk_update',
        );
      });
      return { updated: done, errors };
    }) satisfies OperationHandler<typeof customerBulkUpdate>,

    disable: (async (input, context) => {
      const [out] = await presentCustomers([
        await setStatus(input.id, 'disabled', input.reason, context),
      ]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerDisable>,

    enable: (async (input, context) => {
      const [out] = await presentCustomers([
        await setStatus(input.id, 'active', undefined, context),
      ]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerEnable>,

    bulkSetStatus: (async (input, context) => {
      if (input.status === 'disabled' && textOrNull(input.reason) === null) {
        throw new ApiError({ code: 'REQUIRED', field: 'reason' });
      }
      const { done, errors } = await eachId(input.ids, (id) =>
        setStatus(id, input.status, input.reason, context),
      );
      return { updated: done, errors };
    }) satisfies OperationHandler<typeof customerBulkSetStatus>,

    delete: (async (input, context) => {
      const [out] = await presentCustomers([
        await deleteOne(input.id, input.erase_after_days, context),
      ]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerDelete>,

    bulkDelete: (async (input, context) => {
      const { done, errors } = await eachId(input.ids, (id) =>
        deleteOne(id, input.erase_after_days, context),
      );
      return { deleted: done, errors };
    }) satisfies OperationHandler<typeof customerBulkDelete>,

    restore: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      if (current.status !== 'deleted' || current.erased_at !== null) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: current.status, to: 'active' },
        });
      }
      let restored: CustomerRow | undefined;
      try {
        [restored] = await db
          .update(schema.customer)
          .set({
            status: 'active',
            deleted_at: null,
            erasure_scheduled_for: null,
            version: sql`${schema.customer.version} + 1`,
            ...actorColumns(context),
          })
          .where(eq(schema.customer.id, current.id))
          .returning();
      } catch (error) {
        throw uniqueViolation(error, 'email');
      }
      if (!restored) throw notFound();
      await recordTimeline(environment.id, current.id, 'account_restored', context);
      await writeAudit(deps.audit, context, {
        operation: 'customer.restore',
        action: 'update',
        resource: { type: 'customer', id: current.id, display: current.email },
        before: current,
        after: restored,
      });
      await emit(context, 'customer.restored', current.id, await customerSnapshot(restored));
      const [out] = await presentCustomers([restored]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerRestore>,

    metadataUpdate: (async (input, context) => {
      const environment = environmentOf(context);
      const current = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      assertEditable(current);
      const metadata = patchMetadata(current.metadata, input.metadata ?? {});
      const privateMetadata = patchMetadata(current.private_metadata, input.private_metadata ?? {});
      metadataLimits(metadata, 'metadata');
      metadataLimits(privateMetadata, 'private_metadata');
      const [updated] = await db
        .update(schema.customer)
        .set({
          metadata,
          private_metadata: privateMetadata,
          version: sql`${schema.customer.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.customer.id, current.id))
        .returning();
      if (!updated) throw notFound();
      await writeAudit(deps.audit, context, {
        operation: 'customer.metadata_update',
        action: 'update',
        resource: { type: 'customer', id: current.id, display: current.email },
        before: current,
        after: updated,
      });
      await emit(context, 'customer.metadata_updated', current.id, {
        id: cus(current.id),
        metadata: updated.metadata,
        private_metadata_keys_changed: Object.keys(input.private_metadata ?? {}),
      });
      const [out] = await presentCustomers([updated]);
      return out as Customer;
    }) satisfies OperationHandler<typeof customerMetadataUpdate>,

    timeline: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { field: 'id' });
      const list = resolveList(input, {
        sortable: ['occurred_at'],
        defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
      });
      const cursorQuery = {
        op: 'customer.timeline',
        filter: [customer.id, input.types ?? null],
        sort: list.sort,
      };
      const columns: SortColumns = { id: sql`id`, occurred_at: sql`occurred_at` };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const found = await db.execute<schema.CustomerEventRow>(sql`
        select * from customer_event
        where environment_id = ${environment.id} and customer_id = ${customer.id}
          ${
            input.types && input.types.length > 0
              ? sql`and type in (${sql.join(
                  input.types.map((t) => sql`${t}`),
                  sql`, `,
                )})`
              : sql``
          }
          and ${after ? keysetWhere(list.sort, after, columns) : sql`true`}
        order by ${orderBy(list.sort, columns)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      return {
        items: page.items.map((row) => ({
          id: encodeEvent(row.id),
          customer_id: cus(customer.id),
          type: row.type,
          occurred_at: new Date(row.occurred_at).toISOString(),
          actor: { type: row.actor_type, id: row.actor_id },
          order_id: row.order_id,
          related_customer_id: row.related_customer_id ? cus(row.related_customer_id) : null,
          data: row.data,
        })),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof customerTimeline>,
  };
}

import { encodePublicId } from '@commerce/contracts';
const encodeEvent = (id: string) => encodePublicId('cev', id);

export type CustomerHandlers = ReturnType<typeof customerHandlers>;
