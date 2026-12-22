// F19 §9.9 results (slice F19.20 part 1): what happened to the emails of a one-time email or an
// automation (from `message`) and the orders counted for them (from `conversion_attribution`).
// Amounts are added up per currency only.
import type { ResultCounts } from '@commerce/contracts';
import { db, sql } from '@commerce/db';

export type ResultSource = 'broadcast_id' | 'journey_id';

type Counts = Omit<ResultCounts, 'recipients'> & { queued: number };

const empty = (): Counts => ({
  queued: 0,
  waiting: 0,
  sent: 0,
  delivered: 0,
  opened: 0,
  clicked: 0,
  unsubscribed: 0,
  failed: 0,
  skipped: 0,
  skipped_by_reason: [],
  orders: 0,
  revenue: [],
});

/** At least two decimals, more only when the amount has them. */
export const money = (value: string): string => {
  const [units = '0', fraction = ''] = value.split('.');
  return `${units}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
};

export const BY_NODE = '\u0000';

/**
 * Counts per source id, and per step when `byNode` (key `<id>\u0000<node>`). Test emails are
 * left out.
 */
export async function resultCounts(
  source: ResultSource,
  ids: readonly string[],
  byNode = false,
): Promise<Map<string, Counts>> {
  const out = new Map<string, Counts>();
  if (ids.length === 0) return out;
  const column = sql.identifier(source);
  const node = byNode ? sql`coalesce(node_id, '')` : sql`''`;
  const wanted = sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;
  const entry = (id: string, step: string): Counts => {
    const key = byNode ? `${id}${BY_NODE}${step}` : id;
    let found = out.get(key);
    if (!found) out.set(key, (found = empty()));
    return found;
  };

  const sent = await db.execute<Record<string, string>>(sql`
    select ${column}::text as id, ${node} as node,
           count(*) as queued,
           count(*) filter (where status in ('queued', 'scheduled', 'sending')) as waiting,
           count(*) filter (where sent_at is not null) as sent,
           count(*) filter (where delivered_at is not null) as delivered,
           count(*) filter (where first_human_opened_at is not null) as opened,
           count(*) filter (where first_clicked_at is not null) as clicked,
           count(*) filter (where unsubscribed_at is not null) as unsubscribed,
           count(*) filter (where status = 'failed') as failed
      from message
     where ${column} = any(${wanted}) and is_test = false
     group by 1, 2`);
  for (const row of sent.rows) {
    const counts = entry(row['id'] ?? '', row['node'] ?? '');
    for (const key of [
      'queued',
      'waiting',
      'sent',
      'delivered',
      'opened',
      'clicked',
      'unsubscribed',
      'failed',
    ] as const) {
      counts[key] = Number(row[key]);
    }
  }

  const skipped = await db.execute<{ id: string; node: string; reason: string; n: string }>(sql`
    select ${column}::text as id, ${node} as node,
           case when status = 'expired' then 'expired' else drop_reason end as reason,
           count(*) as n
      from message
     where ${column} = any(${wanted}) and is_test = false and status in ('dropped', 'expired')
     group by 1, 2, 3
     order by 4 desc, 3`);
  for (const row of skipped.rows) {
    const counts = entry(row.id, row.node);
    counts.skipped += Number(row.n);
    counts.skipped_by_reason.push({
      reason: row.reason as Counts['skipped_by_reason'][number]['reason'],
      count: Number(row.n),
    });
  }

  const orders = await db.execute<{
    id: string;
    node: string;
    currency: string;
    n: string;
    gross: string;
    net: string;
  }>(sql`
    select ${column}::text as id, ${node} as node, currency, count(*) as n,
           sum(revenue_amount)::text as gross,
           sum(greatest(revenue_amount - refunded_amount, 0))::text as net
      from conversion_attribution
     where ${column} = any(${wanted}) and model = 'last_touch' and status = 'active'
     group by 1, 2, 3
     order by 3`);
  for (const row of orders.rows) {
    const counts = entry(row.id, row.node);
    counts.orders += Number(row.n);
    counts.revenue.push({ currency: row.currency, gross: money(row.gross), net: money(row.net) });
  }
  return out;
}

/** The public shape; `recipients` defaults to the emails queued. */
export function presentCounts(counts: Counts | undefined, recipients?: number): ResultCounts {
  const { queued, ...rest } = counts ?? empty();
  return { recipients: recipients ?? queued, ...rest };
}

/**
 * A one-time email: recipients who are not queued yet are waiting, or, once it is cancelled,
 * skipped because of that.
 */
export function broadcastCounts(
  counts: Counts | undefined,
  broadcast: { status: string; recipient_count: number | null },
): ResultCounts {
  const base = counts ?? empty();
  const recipients = broadcast.recipient_count ?? base.queued;
  const unqueued = Math.max(0, recipients - base.queued);
  const result = presentCounts(base, recipients);
  if (unqueued === 0) return result;
  if (broadcast.status !== 'cancelled') {
    return { ...result, waiting: result.waiting + unqueued };
  }
  const reasons = result.skipped_by_reason.map((item) => ({ ...item }));
  const cancelled = reasons.find((item) => item.reason === 'broadcast_cancelled');
  if (cancelled) cancelled.count += unqueued;
  else reasons.push({ reason: 'broadcast_cancelled', count: unqueued });
  return { ...result, skipped: result.skipped + unqueued, skipped_by_reason: reasons };
}
