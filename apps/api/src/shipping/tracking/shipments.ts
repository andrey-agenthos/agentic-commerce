import {
  encodePublicId,
  resolveList,
  SHIPMENT_STUCK_DAYS,
  type ListSpec,
  type Shipment,
  type shipmentList,
} from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../../attributes/sql-filter.js';
import { environmentOf } from '../../attributes/support.js';
import type { OperationHandler } from '../../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../../lists/index.js';
import { shipmentFulfillments, shipmentOrders } from '../../orders/fulfillment-lookup.js';
import { KeyChannelAccess } from '../../products/ports.js';
import type { ShippingDependencies } from '../ports.js';

// F17 §12.10 the Shipments list (slice F17.11): labels, and fulfillments with a tracking number or
// tracking events that no live label covers. Both are one relation, so a page, its filters and its
// counts run over them together.

const channels = new KeyChannelAccess();

const LIST_SPEC: ListSpec = {
  filters: {
    kind: ['eq', 'in'],
    order_id: ['eq', 'in'],
    fulfillment_id: ['eq', 'in'],
    carrier: ['eq', 'in', 'contains'],
    carrier_account_id: ['eq', 'in'],
    service_code: ['eq', 'in'],
    channel_id: ['eq', 'in'],
    label_status: ['eq', 'in'],
    tracking_status: ['eq', 'in'],
    is_return: ['eq'],
    is_stuck: ['eq'],
    delivered_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['created_at', 'last_update_at', 'estimated_delivery_on'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`s.id`,
  created_at: sql`s.created_at`,
  last_update_at: sql`s.last_update_at`,
  estimated_delivery_on: sql`s.estimated_delivery_on`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`s.id`, type: 'uuid', prefix: 'lbl' },
  external_reference: { expr: sql`null::text`, type: 'text' },
  created_at: { expr: sql`s.created_at`, type: 'timestamp' },
  updated_at: { expr: sql`s.updated_at`, type: 'timestamp' },
  kind: { expr: sql`s.kind`, type: 'text' },
  order_id: { expr: sql`s.order_id`, type: 'uuid', prefix: 'ord' },
  fulfillment_id: { expr: sql`s.fulfillment_id`, type: 'uuid', prefix: 'ful' },
  carrier: { expr: sql`s.carrier`, type: 'text' },
  carrier_account_id: { expr: sql`s.carrier_account_id`, type: 'uuid', prefix: 'cra' },
  service_code: { expr: sql`s.service_code`, type: 'text' },
  channel_id: { expr: sql`o.channel_id`, type: 'uuid', prefix: 'chn' },
  label_status: { expr: sql`s.label_status`, type: 'text' },
  tracking_status: { expr: sql`s.tracking_status`, type: 'text' },
  is_return: { expr: sql`s.is_return`, type: 'boolean' },
  is_stuck: { expr: sql`s.is_stuck`, type: 'boolean' },
  delivered_at: { expr: sql`s.delivered_at`, type: 'timestamp' },
};

const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');

type Row = {
  id: string;
  kind: Shipment['kind'];
  order_id: string;
  order_number: string | null;
  channel_id: string | null;
  fulfillment_id: string | null;
  fulfillment_number: string | null;
  return_id: string | null;
  is_return: boolean;
  carrier: string | null;
  carrier_account_id: string | null;
  carrier_account_name: string | null;
  service_code: string | null;
  service_name: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  parcels_count: number | null;
  label_status: Shipment['label_status'];
  tracking_status: Shipment['tracking_status'];
  last_update_at: string;
  is_stuck: boolean;
  estimated_delivery_on: string | null;
  delivered_at: string | null;
  cost_amount: string | null;
  cost_currency: string | null;
  has_label_file: boolean;
  created_at: string;
  updated_at: string;
};

/** Statuses no update follows. */
const FINISHED = sql`('delivered', 'returned', 'cancelled')`;

/**
 * Labels and manual shipments in one shape. The status of a manual shipment is its latest tracking
 * event, unless staff already moved the fulfillment past it (delivered, or shipped without events).
 */
function shipments(environmentId: string, now: Date) {
  const stuckBefore = new Date(now.getTime() - SHIPMENT_STUCK_DAYS * 24 * 3600_000).toISOString();
  return sql`(
    select u.*, (
      coalesce(u.label_status, 'purchased') = 'purchased'
      and coalesce(u.tracking_status, 'label_created') not in ${FINISHED}
      and u.last_update_at < ${stuckBefore}::timestamptz
    ) as is_stuck
    from (
      select l.id, 'label' as kind, l.order_id, l.fulfillment_id, l.return_id, l.is_return,
        l.carrier, l.carrier_account_id, l.service_code, l.service_name, l.tracking_number,
        l.tracking_url, jsonb_array_length(l.parcels) as parcels_count, l.status as label_status,
        l.tracking_status,
        coalesce(l.tracking_status_at, l.purchased_at, l.created_at) as last_update_at,
        l.estimated_delivery_on, l.delivered_at, l.cost_amount, l.cost_currency,
        l.label_asset_id is not null as has_label_file, l.created_at, l.updated_at
      from shipment_label l
      where l.environment_id = ${environmentId}
      union all
      select f.id, 'manual', f.order_id, f.id, null, false,
        f.carrier, null, null, f.shipping_method_name, f.tracking_number,
        f.tracking_url, null, null,
        case
          when f.status = 'delivered' then 'delivered'
          when e.status is not null then e.status
          when f.status = 'shipped' then 'in_transit'
        end,
        greatest(e.occurred_at, f.delivered_at, f.shipped_at, f.created_at),
        null, f.delivered_at, null, null,
        false, f.created_at, f.updated_at
      from ${shipmentFulfillments} f
      left join shipment_tracking_event e
        on e.fulfillment_id = f.id and e.shipment_label_id is null and e.is_latest
      where f.environment_id = ${environmentId}
        and (f.tracking_number is not null or e.id is not null)
        and not exists (
          select 1 from shipment_label l where l.fulfillment_id = f.id
            and l.status in ('pending', 'purchased', 'void_requested', 'void_failed'))
    ) u)`;
}

const iso = (value: string | null) => (value === null ? null : new Date(value).toISOString());

function present(row: Row): Shipment {
  return {
    id: encodePublicId(row.kind === 'label' ? 'lbl' : 'ful', row.id),
    kind: row.kind,
    order: { id: encodePublicId('ord', row.order_id), number: row.order_number },
    fulfillment:
      row.fulfillment_id !== null && row.fulfillment_number !== null
        ? { id: encodePublicId('ful', row.fulfillment_id), number: row.fulfillment_number }
        : null,
    return_id: row.return_id === null ? null : encodePublicId('ret', row.return_id),
    is_return: row.is_return,
    channel_id: row.channel_id === null ? null : encodePublicId('chn', row.channel_id),
    carrier: row.carrier,
    carrier_account:
      row.carrier_account_id === null
        ? null
        : { id: encodePublicId('cra', row.carrier_account_id), name: row.carrier_account_name },
    service_code: row.service_code,
    service_name: row.service_name,
    tracking_number: row.tracking_number,
    tracking_url: row.tracking_url,
    parcels_count: row.parcels_count,
    label_status: row.label_status,
    tracking_status: row.tracking_status,
    last_update_at: new Date(row.last_update_at).toISOString(),
    is_stuck: row.is_stuck,
    estimated_delivery_on: row.estimated_delivery_on,
    delivered_at: iso(row.delivered_at),
    cost:
      row.cost_amount !== null && row.cost_currency !== null
        ? { amount: row.cost_amount, currency: row.cost_currency }
        : null,
    has_label_file: row.has_label_file,
    created_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export function shipmentListHandler(
  deps: Pick<ShippingDependencies, 'now'>,
): OperationHandler<typeof shipmentList> {
  return async (input, context) => {
    const environment = environmentOf(context);
    const list = resolveList(input, LIST_SPEC);
    const cursorQuery = {
      op: 'shipment.list',
      filter: input.filter ?? null,
      search: list.search,
      sort: list.sort,
    };
    const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
    const allowed = await channels.allowed(context);
    const like = list.search ? `%${escapeLike(list.search.replace(/^#/, ''))}%` : undefined;
    const where = sql`${predicateToSql(list.filter, FILTER_COLUMNS)}
      ${like ? sql`and (s.tracking_number ilike ${like} or o.number ilike ${like})` : sql``}
      ${
        allowed === null
          ? sql``
          : allowed.size === 0
            ? sql`and false`
            : sql`and o.channel_id in (${sql.join(
                [...allowed].map((id) => sql`${id}`),
                sql`, `,
              )})`
      }`;
    const source = sql`from ${shipments(environment.id, deps.now())} s
      join ${shipmentOrders} o on o.id = s.order_id`;
    const found = await db.execute<Row>(sql`
      select s.*, o.number as order_number, o.channel_id, f.number as fulfillment_number,
        a.name as carrier_account_name
      ${source}
      left join ${shipmentFulfillments} f on f.id = s.fulfillment_id
      left join carrier_account a on a.id = s.carrier_account_id
      where ${where} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
      order by ${orderBy(list.sort, SORT_COLUMNS)}
      limit ${list.first + 1}`);
    const page = buildPage(found.rows, list, cursorQuery, context.cursors);
    let total: number | undefined;
    if (list.includeTotal) {
      const counted = await db.execute<{ n: number }>(
        sql`select count(*)::int as n ${source} where ${where}`,
      );
      total = counted.rows[0]?.n ?? 0;
    }
    return {
      items: page.items.map(present),
      page_info: page.page_info,
      ...(total === undefined ? {} : { total_count: total }),
    };
  };
}
