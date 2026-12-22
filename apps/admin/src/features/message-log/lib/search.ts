import {
  MESSAGE_CHANNEL_VALUES,
  MESSAGE_DROP_REASON_VALUES,
  MESSAGE_SOURCE_TYPE_VALUES,
  MESSAGE_STATUS_VALUES,
  type messageList,
} from '@commerce/contracts';
import { z } from 'zod';

export const MESSAGE_RANGES = ['24h', '7d', '30d', 'all'] as const;

/** The URL state of the message log (05 §2): filters and the opened message are search params. */
export const messageLogSearchSchema = z.object({
  range: z.enum(MESSAGE_RANGES).optional().catch(undefined),
  status: z.enum(MESSAGE_STATUS_VALUES).optional().catch(undefined),
  channel: z.enum(MESSAGE_CHANNEL_VALUES).optional().catch(undefined),
  source_type: z.enum(MESSAGE_SOURCE_TYPE_VALUES).optional().catch(undefined),
  drop_reason: z.enum(MESSAGE_DROP_REASON_VALUES).optional().catch(undefined),
  customer_id: z.string().max(64).optional().catch(undefined),
  message: z.string().max(64).optional().catch(undefined),
});
export type MessageLogSearch = z.infer<typeof messageLogSearchSchema>;

type ListFilter = Omit<z.input<typeof messageList.input>, 'first' | 'after' | 'include_total'>;

const HOURS = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 } as const;

/** The `message.list` filter of a search; `from` is computed per fetch, so the cache key stays stable. */
export function filterOfSearch(search: MessageLogSearch, now: Date = new Date()): ListFilter {
  const filter: ListFilter = {};
  const range = search.range ?? '7d';
  if (range !== 'all')
    filter.from = new Date(now.getTime() - HOURS[range] * 3_600_000).toISOString();
  if (search.status) filter.status = search.status;
  if (search.channel) filter.channel = search.channel;
  if (search.source_type) filter.source_type = search.source_type;
  if (search.drop_reason) filter.drop_reason = search.drop_reason;
  if (search.customer_id?.trim()) filter.customer_id = search.customer_id.trim();
  return filter;
}
