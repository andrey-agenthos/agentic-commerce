import { callOperation } from '@commerce/api-client';
import {
  searchIndexCancelBuild,
  searchIndexDocument,
  searchIndexList,
  searchIndexReindex,
  searchIndexRollback,
  type SearchIndex,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { indexesQuery, searchSettingsQuery } from '../api/queries';
import { Labeled } from '../components/inputs';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { errorText, firstError } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';

const HEALTH_TONE: Record<'ok' | 'degraded' | 'down' | 'building', StatusTone> = {
  ok: 'ok',
  degraded: 'warn',
  down: 'bad',
  building: 'info',
};

type Confirming =
  | { kind: 'reindex'; alias: string | null }
  | { kind: 'rollback'; alias: string; version: number }
  | null;

/** Settings › Search › Index status (§12.14). */
export function IndexTab() {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const { dashboard, canReindex } = useSearchContext();
  const queryClient = useQueryClient();
  const indexes = useQuery({ ...indexesQuery(api), refetchInterval: 10_000 });
  const settings = useQuery(searchSettingsQuery(api, null));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const aliases = indexes.data?.items ?? [];
  const channelName = (id: string | null) =>
    dashboard.channels.find((item) => item.id === id)?.name ?? id ?? t(m.common.dash);

  const run = async (action: () => Promise<unknown>, done: string) => {
    setMessage(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: [searchIndexList.name] });
      setMessage({ ok: true, text: done });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };

  return (
    <section
      aria-label={t(m.index.title)}
      className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 p-4 lg:p-6"
    >
      <div className="flex items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">{t(m.index.title)}</h2>
        {canReindex ? (
          <Button
            onClick={() => {
              setConfirming({ kind: 'reindex', alias: null });
            }}
          >
            {t(m.index.reindexAll)}
          </Button>
        ) : null}
      </div>
      {settings.data?.reindex_required ? (
        <p className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm">
          {t(m.scope.reindexRequired)}
        </p>
      ) : null}
      {message ? (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
        >
          {message.text}
        </p>
      ) : null}
      {indexes.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.common.loadFailed)}
        </p>
      ) : indexes.data && aliases.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.index.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.index.channel)}</th>
              <th className="py-1 font-normal">{t(m.index.locale)}</th>
              <th className="py-1 font-normal">{t(m.index.liveVersion)}</th>
              <th className="py-1 font-normal">{t(m.index.documents)}</th>
              <th className="py-1 font-normal">{t(m.index.lag)}</th>
              <th className="py-1 font-normal">{t(m.index.pending)}</th>
              <th className="py-1 font-normal">{t(m.index.health)}</th>
              <th className="py-1 font-normal">{t(m.index.promoted)}</th>
              <th className="py-1 font-normal">{t(m.index.building)}</th>
              <th className="py-1 font-normal">
                <span className="sr-only">{t(m.common.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {aliases.map((item) => (
              <tr key={item.alias} className="border-border border-t align-top">
                <td className="py-2">{channelName(item.channel_id)}</td>
                <td className="num py-2">{item.locale}</td>
                <td className="num py-2">
                  {item.live
                    ? t(m.index.version, { version: item.live.index_version })
                    : t(m.common.dash)}
                </td>
                <td className="num py-2">{format.number(item.live?.document_count ?? 0)}</td>
                <td className="num py-2">{format.number(item.lag_seconds)}</td>
                <td className="num py-2">{format.number(item.pending_tasks)}</td>
                <td className="py-2">
                  <StatusBadge tone={HEALTH_TONE[item.health]}>
                    {t(m.health[item.health])}
                  </StatusBadge>
                </td>
                <td className="text-muted-fg py-2">
                  {item.live?.promoted_at
                    ? format.dateTime(item.live.promoted_at)
                    : t(m.common.dash)}
                </td>
                <td className="py-2">
                  {item.building ? <BuildProgress index={item.building} /> : t(m.common.dash)}
                </td>
                <td className="py-2 text-right">
                  <span className="inline-flex flex-wrap justify-end gap-1">
                    <Button
                      size="sm"
                      aria-label={t(m.index.inspectLabel, { alias: item.alias })}
                      disabled={!item.live}
                      onClick={() => {
                        setInspecting(item.alias);
                      }}
                    >
                      {t(m.index.inspect)}
                    </Button>
                    {canReindex ? (
                      <>
                        <Button
                          size="sm"
                          aria-label={t(m.index.reindexLabel, { alias: item.alias })}
                          onClick={() => {
                            setConfirming({ kind: 'reindex', alias: item.alias });
                          }}
                        >
                          {t(m.index.reindex)}
                        </Button>
                        {item.building ? (
                          <Button
                            size="sm"
                            variant="danger-outline"
                            aria-label={t(m.index.cancelLabel, { alias: item.alias })}
                            onClick={() => {
                              const id = item.building?.id;
                              if (id) {
                                void run(
                                  () => callOperation(api, searchIndexCancelBuild, { id }),
                                  t(m.index.cancelled),
                                );
                              }
                            }}
                          >
                            {t(m.index.cancel)}
                          </Button>
                        ) : null}
                        {item.rollback ? (
                          <Button
                            size="sm"
                            aria-label={t(m.index.rollbackLabel, { alias: item.alias })}
                            onClick={() => {
                              setConfirming({
                                kind: 'rollback',
                                alias: item.alias,
                                version: item.rollback?.index_version ?? 0,
                              });
                            }}
                          >
                            {t(m.index.rollback)}
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(confirming?.kind === 'rollback' ? m.index.rollbackTitle : m.index.reindexTitle)}
        body={
          confirming?.kind === 'rollback'
            ? t(m.index.rollbackBody, { version: confirming.version })
            : t(m.index.reindexBody)
        }
        confirmLabel={t(confirming?.kind === 'rollback' ? m.index.rollback : m.index.reindex)}
        onConfirm={() => {
          const current = confirming;
          setConfirming(null);
          if (current?.kind === 'rollback') {
            void run(
              () => callOperation(api, searchIndexRollback, { alias: current.alias }),
              t(m.index.rolledBack),
            );
          } else if (current?.kind === 'reindex') {
            void run(
              () =>
                callOperation(
                  api,
                  searchIndexReindex,
                  current.alias === null
                    ? { scope: 'all' }
                    : { scope: 'alias', alias: current.alias },
                ),
              t(m.index.reindexStarted),
            );
          }
        }}
      />
      {inspecting ? (
        <InspectDialog
          alias={inspecting}
          onClose={() => {
            setInspecting(null);
          }}
        />
      ) : null}
    </section>
  );
}

function BuildProgress({ index }: { index: SearchIndex }) {
  const t = useT();
  const pct = Math.round(index.progress_pct);
  return (
    <div className="flex w-40 flex-col gap-1">
      <span className="num text-xs">
        {t(m.index.buildProgress, {
          version: index.index_version,
          status: t(m.indexStatus[index.status]),
          pct,
        })}
      </span>
      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="bg-subtle h-1.5 overflow-hidden rounded-full"
      >
        <div className="bg-inverse-bg h-full" style={{ width: `${String(pct)}%` }} />
      </div>
    </div>
  );
}

/** "Inspect document": what the live index holds for one product. */
function InspectDialog({ alias, onClose }: { alias: string; onClose: () => void }) {
  const t = useT();
  const api = useSearchApi();
  const id = useId();
  const [product, setProduct] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const document = useQuery({
    queryKey: [searchIndexDocument.name, api, alias, shown],
    enabled: shown !== null,
    retry: false,
    queryFn: () => callOperation(api, searchIndexDocument, { alias, product: shown ?? '' }),
  });
  return (
    <Dialog
      open
      variant="large"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.index.inspectTitle)}
      description={alias}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (product.trim() !== '') setShown(product.trim());
        }}
      >
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Labeled id={id} label={t(m.index.product)}>
              <Input
                id={id}
                value={product}
                onChange={(event) => {
                  setProduct(event.target.value);
                }}
              />
            </Labeled>
          </div>
          <Button type="submit">{t(m.index.show)}</Button>
        </div>
        {document.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {firstError(document.error)?.code === 'NOT_FOUND'
              ? t(m.index.notIndexed)
              : errorText(t, document.error)}
          </p>
        ) : document.data ? (
          <pre className="bg-subtle num max-h-[50vh] overflow-auto rounded-md p-3 text-xs">
            {JSON.stringify(document.data.document, null, 2)}
          </pre>
        ) : null}
      </form>
    </Dialog>
  );
}
