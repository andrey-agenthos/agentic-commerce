import { ApiRequestError, callOperation } from '@commerce/api-client';
import { stocktakeRecordCounts } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { stocktakeQuery, type Client } from '../api/count-queries';

export type QueuedCount = { mode: 'set' | 'add'; quantity: number };
type Queue = Readonly<Record<string, QueuedCount>>;

const SAVE_AFTER_MS = 600;
const RETRY_AFTER_MS = 5000;
/** `stocktake.record_counts` takes 500 counts at most. */
const BATCH = 500;

/** A later "set" replaces what waits; an "add" goes on top of it. */
export function enqueue(queue: Queue, variantId: string, count: QueuedCount): Queue {
  const waiting = queue[variantId];
  return {
    ...queue,
    [variantId]:
      count.mode === 'add' && waiting
        ? { mode: waiting.mode, quantity: waiting.quantity + count.quantity }
        : count,
  };
}

/** What still waits after `sent` was saved: counts entered while the request ran stay. */
export function settle(queue: Queue, sent: Queue): Queue {
  const left: Record<string, QueuedCount> = {};
  for (const [variantId, count] of Object.entries(queue)) {
    const saved = sent[variantId];
    if (!saved) left[variantId] = count;
    else if (count.mode === 'add' && count.quantity !== saved.quantity) {
      left[variantId] = { mode: 'add', quantity: count.quantity - saved.quantity };
    } else if (count.mode !== saved.mode || count.quantity !== saved.quantity) {
      left[variantId] = count;
    }
  }
  return left;
}

/**
 * §12.9 autosave of the counting view: counts are saved together shortly after the last one, and
 * kept and sent again while there is no connection. A count the API refuses is dropped and reported.
 */
export function useCountQueue(client: Client, id: string, onRejected: (error: unknown) => void) {
  const queryClient = useQueryClient();
  const [queue, setQueue] = useState<Queue>({});
  const [sending, setSending] = useState(false);
  const [offline, setOffline] = useState(false);

  // The timer and the request are outside React: a newer count restarts the wait.
  useEffect(() => {
    if (sending || Object.keys(queue).length === 0) return;
    const send = async () => {
      const batch = Object.fromEntries(Object.entries(queue).slice(0, BATCH));
      setSending(true);
      try {
        const take = await callOperation(client, stocktakeRecordCounts, {
          id,
          counts: Object.entries(batch).map(([variantId, count]) => ({
            variant_id: variantId,
            counted_quantity: count.quantity,
            mode: count.mode,
          })),
        });
        queryClient.setQueryData(stocktakeQuery(client, id).queryKey, take);
        setQueue((current) => settle(current, batch));
        setOffline(false);
      } catch (error) {
        if (error instanceof ApiRequestError && error.status < 500) {
          setQueue((current) => settle(current, batch));
          onRejected(error);
          void queryClient.invalidateQueries();
        } else {
          setOffline(true);
        }
      } finally {
        setSending(false);
      }
    };
    const timer = setTimeout(() => void send(), offline ? RETRY_AFTER_MS : SAVE_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [queue, sending, offline, client, id, onRejected, queryClient]);

  return {
    queue,
    waiting: Object.keys(queue).length,
    offline,
    count: (variantId: string, entry: QueuedCount) => {
      setQueue((current) => enqueue(current, variantId, entry));
    },
  };
}
