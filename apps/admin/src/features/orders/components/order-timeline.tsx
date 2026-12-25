import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { orderAddNote, orderDeleteNote } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, StatusBadge, Textarea } from '../../../shared/ui';
import { orderTimelineQuery } from '../api/queries';
import { orderMessages as m } from '../messages';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  orderId: string;
  canNote: boolean;
  /** Only the staff notes, for a draft: every change of a draft is an event of its own. */
  notesOnly?: boolean;
};

const EVENT_LABELS: Record<string, (typeof m.timeline.events)[keyof typeof m.timeline.events]> =
  m.timeline.events;

/** The order timeline (§5.4) with the note composer (slice F18.1). */
export function OrderTimeline({ client, orderId, canNote, notesOnly = false }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const { data: timeline } = useSuspenseQuery(
    orderTimelineQuery(
      client,
      client.environmentId,
      orderId,
      notesOnly ? ['note_added'] : undefined,
    ),
  );
  const [message, setMessage] = useState('');
  const [visible, setVisible] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries();

  const run = async (action: () => Promise<unknown>, after?: () => void) => {
    setProblem(null);
    try {
      await action();
      after?.();
      await refresh();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.timeline.noteFailed));
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">
        {t(notesOnly ? m.timeline.notes : m.timeline.title)}
      </h2>
      {canNote ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label={t(m.timeline.notePlaceholder)}
            placeholder={t(m.timeline.notePlaceholder)}
            rows={3}
            value={message}
            onChange={(event) => {
              setMessage(event.target.value);
            }}
          />
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              id="order-note-visible"
              checked={visible}
              onCheckedChange={(value) => {
                setVisible(value);
              }}
            />
            <label htmlFor="order-note-visible">{t(m.timeline.customerVisible)}</label>
          </div>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          <div>
            <Button
              variant="primary"
              disabled={message.trim() === ''}
              onClick={() => {
                void run(
                  () =>
                    callOperation(client, orderAddNote, {
                      id: orderId,
                      message: message.trim(),
                      is_customer_visible: visible,
                      notify_customer: false,
                    }),
                  () => {
                    setMessage('');
                    setVisible(false);
                  },
                );
              }}
            >
              {t(m.timeline.addNote)}
            </Button>
          </div>
        </div>
      ) : null}
      {timeline.items.length === 0 && !notesOnly ? (
        <p className="text-muted-fg text-sm">{t(m.timeline.empty)}</p>
      ) : null}
      <ol className="flex flex-col gap-2">
        {timeline.items.map((entry) => (
          <li key={entry.id} className="border-border rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-2 font-medium">
                {t(EVENT_LABELS[entry.type] ?? m.timeline.events.other)}
                {entry.is_customer_visible ? (
                  <StatusBadge tone="info">{t(m.timeline.customerVisible)}</StatusBadge>
                ) : null}
              </span>
              <span className="text-muted-fg text-xs">
                {format.dateTime(entry.occurred_at)}
                {entry.edited_at ? ` · ${t(m.timeline.edited)}` : null}
              </span>
            </div>
            {entry.message ? <p className="mt-1 whitespace-pre-wrap">{entry.message}</p> : null}
            {canNote && entry.type === 'note_added' ? (
              <div className="mt-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    void run(() => callOperation(client, orderDeleteNote, { event_id: entry.id }));
                  }}
                >
                  {t(m.timeline.deleteNote)}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
