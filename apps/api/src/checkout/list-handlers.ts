import {
  ApiError,
  FILTER_OPS,
  encodePublicId,
  resolveList,
  type CheckoutSummary,
  type ListSpec,
  type checkoutList,
  type checkoutStats,
} from '@commerce/contracts';
import { db, sql, type SQL } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import { environmentOf } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { KeyChannelAccess } from '../products/ports.js';
import { formatDecimal } from '../taxes/engine/money.js';
import { decodePublicId } from '@commerce/contracts';
import { currencyDecimals } from './pricing/pipeline.js';
import { findChannel } from '../orders/support.js';
import { notFound } from './store.js';
import { unitsOf } from './pricing/steps.js';

// F15 §9.4 `checkout.list` (slice F15.13). Filters on other modules' data (variant, product, promo
// code, payments) and `recovery_sent`/`recovered` booleans are expressed through this table's own
// columns or wait for a later slice (see the spec's build notes).

type ListInput = Parameters<OperationHandler<typeof checkoutList>>[0];

const keyChannels = new KeyChannelAccess();

const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'neq', 'in', 'nin'],
    origin: ['eq', 'neq', 'in', 'nin'],
    channel_id: ['eq', 'in', 'nin'],
    customer_id: ['eq', 'in', 'is_null'],
    email: ['eq', 'contains', 'starts_with', 'is_null'],
    currency: ['eq', 'in'],
    charge_status: ['eq', 'neq', 'in', 'nin'],
    authorize_status: ['eq', 'neq', 'in', 'nin'],
    has_blocking_problems: ['eq'],
    total_gross: FILTER_OPS.number,
    line_count: FILTER_OPS.number,
    recovery_sent_count: FILTER_OPS.number,
    last_activity_at: FILTER_OPS.ordered,
    created_at: FILTER_OPS.ordered,
    abandoned_at: [...FILTER_OPS.ordered, 'is_null'],
    recovered_at: [...FILTER_OPS.ordered, 'is_null'],
  },
  sortable: ['last_activity_at', 'created_at', 'total_gross', 'abandoned_at', 'line_count'],
  defaultSort: [{ field: 'last_activity_at', direction: 'desc' }],
};

const SORT_COLUMNS: SortColumns = {
  id: sql`c.id`,
  last_activity_at: sql`c.last_activity_at`,
  created_at: sql`c.created_at`,
  total_gross: sql`c.total_gross_amount`,
  abandoned_at: sql`c.abandoned_at`,
  line_count: sql`c.line_count`,
};

const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`c.id`, type: 'uuid', prefix: 'chk' },
  created_at: { expr: sql`c.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`c.updated_at`, type: 'timestamp' },
  status: { expr: sql`c.status`, type: 'text' },
  origin: { expr: sql`c.origin`, type: 'text' },
  channel_id: { expr: sql`c.channel_id`, type: 'uuid', prefix: 'chn' },
  customer_id: { expr: sql`c.customer_id`, type: 'uuid', prefix: 'cus' },
  email: { expr: sql`c.email::text`, type: 'text' },
  currency: { expr: sql`c.currency`, type: 'text' },
  charge_status: { expr: sql`c.charge_status`, type: 'text' },
  authorize_status: { expr: sql`c.authorize_status`, type: 'text' },
  has_blocking_problems: { expr: sql`c.has_blocking_problems`, type: 'boolean' },
  total_gross: { expr: sql`c.total_gross_amount`, type: 'number' },
  line_count: { expr: sql`c.line_count`, type: 'number' },
  recovery_sent_count: { expr: sql`c.recovery_sent_count`, type: 'number' },
  last_activity_at: { expr: sql`c.last_activity_at`, type: 'timestamp' },
  abandoned_at: { expr: sql`c.abandoned_at`, type: 'timestamp' },
  recovered_at: { expr: sql`c.recovered_at`, type: 'timestamp' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

/** `search`: a `chk_…` id exactly, otherwise email or address name contains. */
function searchCondition(search: string | undefined): SQL {
  const text = search?.trim();
  if (!text) return sql`true`;
  const id = decodePublicId('chk', text);
  if (id !== undefined) return sql`c.id = ${id}::uuid`;
  const like = `%${escapeLike(text.toLowerCase())}%`;
  return sql`(
    lower(coalesce(c.email::text, '')) like ${like}
    or lower(coalesce(c.shipping_address->>'first_name', '') || ' ' || coalesce(c.shipping_address->>'last_name', '')) like ${like}
    or lower(coalesce(c.billing_address->>'first_name', '') || ' ' || coalesce(c.billing_address->>'last_name', '')) like ${like}
  )`;
}

function listConditions(input: ListInput, allowed: ReadonlySet<string> | null): SQL {
  const parts: SQL[] = [];
  if (input.status?.length) {
    parts.push(
      sql`c.status in (${sql.join(
        input.status.map((s) => sql`${s}`),
        sql`, `,
      )})`,
    );
  }
  if (input.channel_ids?.length) {
    const ids = input.channel_ids.map((ref) => decodePublicId('chn', ref) ?? ref);
    parts.push(
      sql`c.channel_id::text in (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  }
  if (allowed) {
    if (allowed.size === 0) return sql`false`;
    parts.push(
      sql`c.channel_id::text in (${sql.join(
        [...allowed].map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  }
  return parts.length === 0 ? sql`true` : sql.join(parts, sql` and `);
}

type Row = {
  id: string;
  status: CheckoutSummary['status'];
  origin: CheckoutSummary['origin'];
  channel_id: string;
  currency: string;
  email: string | null;
  customer_id: string | null;
  line_count: number;
  quantity_total: number;
  total_gross: string;
  authorize_status: string;
  charge_status: string;
  has_blocking_problems: boolean;
  abandoned_at: string | Date | null;
  recovery_sent_count: number;
  recovered_at: string | Date | null;
  order_id: string | null;
  last_activity_at: string | Date;
  created_at: string | Date;
};

const iso = (value: string | Date) => new Date(value).toISOString();
const isoOrNull = (value: string | Date | null) => (value === null ? null : iso(value));

async function present(rows: readonly Row[]): Promise<CheckoutSummary[]> {
  const decimals = new Map<string, number>();
  for (const currency of new Set(rows.map((row) => row.currency))) {
    decimals.set(currency, await currencyDecimals(currency));
  }
  return rows.map((row) => ({
    id: encodePublicId('chk', row.id),
    status: row.status,
    origin: row.origin,
    channel_id: encodePublicId('chn', row.channel_id),
    currency: row.currency,
    email: row.email,
    customer_id: row.customer_id === null ? null : encodePublicId('cus', row.customer_id),
    line_count: row.line_count,
    quantity_total: row.quantity_total,
    total_gross: formatDecimal(unitsOf(row.total_gross), decimals.get(row.currency) ?? 2),
    authorize_status: row.authorize_status,
    charge_status: row.charge_status,
    has_blocking_problems: row.has_blocking_problems,
    abandoned_at: isoOrNull(row.abandoned_at),
    recovery_sent_count: row.recovery_sent_count,
    recovered_at: isoOrNull(row.recovered_at),
    order_id: row.order_id === null ? null : encodePublicId('ord', row.order_id),
    last_activity_at: iso(row.last_activity_at),
    created_at: iso(row.created_at),
  }));
}

export const checkoutListHandler: OperationHandler<typeof checkoutList> = async (
  input,
  context,
) => {
  const environment = environmentOf(context);
  const list = resolveList(input, LIST_SPEC);
  const allowed = await keyChannels.allowed(context);
  const cursorQuery = {
    op: 'checkout.list',
    search: list.search,
    filter: [input.filter ?? null, input.status ?? null, input.channel_ids ?? null],
    sort: list.sort,
  };
  const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
  const where = sql`c.environment_id = ${environment.id}
    and c.deleted_at is null
    and ${predicateToSql(list.filter, FILTER_COLUMNS)}
    and ${listConditions(input, allowed)}
    and ${searchCondition(list.search)}`;
  const found = await db.execute<Row>(sql`
    select c.id, c.status, c.origin, c.channel_id, c.currency, c.email::text as email,
           c.customer_id, c.line_count, c.quantity_total, c.total_gross_amount as total_gross,
           c.authorize_status, c.charge_status, c.has_blocking_problems, c.abandoned_at,
           c.recovery_sent_count, c.recovered_at, c.order_id, c.last_activity_at, c.created_at
    from checkout c
    where ${where}
      and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
    order by ${orderBy(list.sort, SORT_COLUMNS)}
    limit ${list.first + 1}`);
  const page = buildPage(found.rows, list, cursorQuery, context.cursors);
  let total: number | undefined;
  if (list.includeTotal) {
    const counted = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from checkout c where ${where}`,
    );
    total = Number(counted.rows[0]?.n ?? 0);
  }
  return {
    items: await present(page.items),
    page_info: page.page_info,
    ...(total === undefined ? {} : { total_count: total }),
  };
};

const DAY_MS = 24 * 60 * 60 * 1000;
type StatsRow = {
  active_count: string;
  active_value: string;
  abandoned_count: string;
  abandoned_value: string;
  recovered_count: string;
  recovered_value: string;
  created_count: string;
  converted_count: string;
};

/** §9.4 `checkout.stats`: one aggregate over the channel's checkouts. */
export const checkoutStatsHandler: OperationHandler<typeof checkoutStats> = async (
  input,
  context,
) => {
  environmentOf(context);
  const channel = await findChannel(input.channel_id);
  const allowed = await keyChannels.allowed(context);
  if (allowed && !allowed.has(channel.id)) throw notFound('channel_id');
  const to = input.to === undefined ? new Date() : new Date(input.to);
  const from =
    input.from === undefined ? new Date(to.getTime() - 30 * DAY_MS) : new Date(input.from);
  if (from.getTime() >= to.getTime()) {
    throw new ApiError({ code: 'INVALID', field: 'from', details: { reason: 'not_before_to' } });
  }
  const f = from.toISOString();
  const t = to.toISOString();
  const found = await db.execute<StatsRow>(sql`
    select
      count(*) filter (where status = 'active')::text as active_count,
      coalesce(sum(total_gross_amount) filter (where status = 'active'), 0)::text as active_value,
      count(*) filter (where abandoned_at >= ${f}::timestamptz and abandoned_at < ${t}::timestamptz)::text
        as abandoned_count,
      coalesce(sum(total_gross_amount) filter (
        where abandoned_at >= ${f}::timestamptz and abandoned_at < ${t}::timestamptz), 0)::text
        as abandoned_value,
      count(*) filter (where recovered_at is not null and status = 'completed'
        and completed_at >= ${f}::timestamptz and completed_at < ${t}::timestamptz)::text
        as recovered_count,
      coalesce(sum(total_gross_amount) filter (where recovered_at is not null and status = 'completed'
        and completed_at >= ${f}::timestamptz and completed_at < ${t}::timestamptz), 0)::text
        as recovered_value,
      count(*) filter (where created_at >= ${f}::timestamptz and created_at < ${t}::timestamptz)::text
        as created_count,
      count(*) filter (where status = 'completed'
        and created_at >= ${f}::timestamptz and created_at < ${t}::timestamptz)::text
        as converted_count
    from checkout
    where channel_id = ${channel.id} and deleted_at is null`);
  const row = found.rows[0];
  const n = (value: string | undefined) => Number(value ?? 0);
  const decimals = await currencyDecimals(channel.currency_code);
  const money = (value: string | undefined) => formatDecimal(unitsOf(value ?? '0'), decimals);
  const ratio = (a: number, b: number) => (b === 0 ? null : Math.round((a / b) * 10_000) / 10_000);
  const abandoned = n(row?.abandoned_count);
  const recovered = n(row?.recovered_count);
  return {
    channel_id: encodePublicId('chn', channel.id),
    currency: channel.currency_code,
    from: f,
    to: t,
    active_count: n(row?.active_count),
    active_value: money(row?.active_value),
    abandoned_count: abandoned,
    abandoned_value: money(row?.abandoned_value),
    recovered_count: recovered,
    recovered_value: money(row?.recovered_value),
    recovery_rate: ratio(recovered, abandoned),
    conversion_rate: ratio(n(row?.converted_count), n(row?.created_count)),
  };
};
