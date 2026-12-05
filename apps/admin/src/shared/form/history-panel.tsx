import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../i18n';
import { Dialog, ErrorPanel } from '../ui';
import { ACTOR_TYPES, historyListStub, type ActorType, type HistoryEntry } from './history-op';
import { formMessages } from './messages';

const ACTOR_LABEL = {
  user: formMessages.history_.user,
  app: formMessages.history_.app,
  api_key: formMessages.history_.apiKey,
  automation: formMessages.history_.automation,
  mcp: formMessages.history_.mcp,
} as const;

type HistoryPanelProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: ApiClientOptions;
  entityType: string;
  entityId: string;
  /** Absolute and relative time of an entry. */
  formatTime: (iso: string) => string;
};

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined ? '' : JSON.stringify(value);
}

function Entry({
  entry,
  formatTime,
}: {
  entry: HistoryEntry;
  formatTime: (iso: string) => string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <li className="border-border border-b py-2 text-sm">
      <p className="font-medium">
        {t(formMessages.history_.actor, {
          name: entry.actor.name,
          type: t(ACTOR_LABEL[entry.actor.type]),
        })}
      </p>
      <p>{entry.action}</p>
      <time
        dateTime={entry.occurred_at}
        title={entry.occurred_at}
        className="text-muted-fg text-xs"
      >
        {formatTime(entry.occurred_at)}
      </time>
      {entry.changes.length > 0 ? (
        <>
          <p className="text-muted-fg text-xs">
            {t(formMessages.history_.changedFields, {
              fields: entry.changes.map((change) => change.field).join(', '),
            })}
          </p>
          <button
            type="button"
            aria-expanded={open}
            className="text-accent text-xs underline"
            onClick={() => {
              setOpen(!open);
            }}
          >
            {t(formMessages.history_.showChanges)}
          </button>
          {open ? (
            <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
              {entry.changes.map((change) => (
                <div key={change.field} className="contents">
                  <dt className="font-medium">{change.field}</dt>
                  <dd>
                    {t(formMessages.history_.diff, {
                      before: text(change.before),
                      after: text(change.after),
                    })}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

/** The technical audit view of one entity: a timeline with field diffs and an actor filter (12.10). */
export function HistoryPanel({
  open,
  onOpenChange,
  api,
  entityType,
  entityId,
  formatTime,
}: HistoryPanelProps) {
  const t = useT();
  const [actor, setActor] = useState<ActorType | ''>('');
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `api` is the client service object; the environment id in the key identifies it
  const query = useInfiniteQuery({
    queryKey: ['history.list', api.environmentId ?? null, entityType, entityId, actor],
    enabled: open,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        api,
        historyListStub,
        {
          entity_type: entityType,
          entity_id: entityId,
          ...(actor ? { actor_type: actor } : {}),
          ...(pageParam ? { after: pageParam } : {}),
        },
        { signal },
      ) as Promise<{
        items: HistoryEntry[];
        page_info: { has_next_page: boolean; end_cursor: string | null };
      }>,
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
  const entries = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      variant="drawer"
      title={t(formMessages.history_.title)}
    >
      <label className="mb-2 flex flex-col gap-1 text-sm">
        {t(formMessages.history_.actorType)}
        <select
          className="border-border bg-panel rounded border px-2 py-1"
          value={actor}
          onChange={(event) => {
            setActor(event.target.value as ActorType | '');
          }}
        >
          <option value="">{t(formMessages.history_.anyActor)}</option>
          {ACTOR_TYPES.map((type) => (
            <option key={type} value={type}>
              {t(ACTOR_LABEL[type])}
            </option>
          ))}
        </select>
      </label>
      {query.isError ? (
        <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />
      ) : entries.length === 0 && !query.isPending ? (
        <p className="text-muted-fg text-sm">{t(formMessages.history_.empty)}</p>
      ) : (
        <ol>
          {entries.map((entry) => (
            <Entry key={entry.id} entry={entry} formatTime={formatTime} />
          ))}
        </ol>
      )}
      {query.hasNextPage ? (
        <button
          type="button"
          className="border-border mt-2 rounded border px-3 py-1.5 text-sm"
          disabled={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          {t(formMessages.history_.loadMore)}
        </button>
      ) : null}
    </Dialog>
  );
}
