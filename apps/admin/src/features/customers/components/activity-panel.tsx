import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { customerNoteCreate, customerNoteDelete, customerNoteUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, StatusBadge } from '../../../shared/ui';
import { customerNotesQuery, customerTimelineQuery } from '../api/queries';
import { customersMessages as m } from '../lib/messages';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  customerId: string;
  canWrite: boolean;
};

const EVENT_LABELS: Record<string, (typeof m.events)[keyof typeof m.events]> = m.events;

export function ActivityPanel({ client, customerId, canWrite }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const { data: notes } = useSuspenseQuery(
    customerNotesQuery(client, client.environmentId, customerId),
  );
  const { data: timeline } = useSuspenseQuery(
    customerTimelineQuery(client, client.environmentId, customerId),
  );
  const [body, setBody] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries();

  const add = async () => {
    setProblem(null);
    try {
      await callOperation(client, customerNoteCreate, {
        customer_id: customerId,
        body: body.trim(),
      });
      setBody('');
      await refresh();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.activity.noteFailed));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t(m.activity.notesTitle)}</h2>
        {canWrite ? (
          <div className="flex flex-col gap-2">
            <textarea
              aria-label={t(m.activity.notePlaceholder)}
              placeholder={t(m.activity.notePlaceholder)}
              rows={3}
              className="border-border bg-panel rounded-md border px-2 py-1 text-sm"
              value={body}
              onChange={(event) => {
                setBody(event.target.value);
              }}
            />
            {problem ? (
              <p role="alert" className="text-bad-fg text-sm">
                {problem}
              </p>
            ) : null}
            <div>
              <Button
                variant="primary"
                disabled={body.trim() === ''}
                onClick={() => {
                  void add();
                }}
              >
                {t(m.activity.addNote)}
              </Button>
            </div>
          </div>
        ) : null}
        {notes.items.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.activity.noNotes)}</p>
        ) : null}
        <ul className="flex flex-col gap-2">
          {notes.items.map((note) => (
            <li key={note.id} className="border-border rounded-lg border p-3 text-sm">
              <div className="mb-1 flex items-center gap-2">
                {note.is_pinned ? (
                  <StatusBadge tone="info">{t(m.activity.pinned)}</StatusBadge>
                ) : null}
                <span className="text-muted-fg text-xs">{format.dateTime(note.created_at)}</span>
              </div>
              <p className="whitespace-pre-wrap">{note.body}</p>
              {canWrite ? (
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      void callOperation(client, customerNoteUpdate, {
                        id: note.id,
                        is_pinned: !note.is_pinned,
                      }).then(refresh);
                    }}
                  >
                    {t(note.is_pinned ? m.activity.unpin : m.activity.pin)}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void callOperation(client, customerNoteDelete, { id: note.id }).then(refresh);
                    }}
                  >
                    {t(m.activity.deleteNote)}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t(m.activity.timelineTitle)}</h2>
        {timeline.items.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.activity.noEvents)}</p>
        ) : null}
        <ol className="flex flex-col gap-2">
          {timeline.items.map((entry) => (
            <li key={entry.id} className="flex justify-between gap-4 text-sm">
              <span>{t(EVENT_LABELS[entry.type] ?? m.events.other)}</span>
              <span className="text-muted-fg text-xs">{format.dateTime(entry.occurred_at)}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
