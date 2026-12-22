import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyDraftSave,
  journeyPause,
  journeyPublish,
  journeyResume,
  journeyStop,
  type JourneyVersion,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { resultsMessages } from '../../results';
import { useNamespaces, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { Button, ErrorPanel, PageHeader, Sheet, StatusBadge } from '../../../shared/ui';
import {
  automationQuery,
  discountsQuery,
  draftQuery,
  emailsQuery,
  problemsQuery,
} from '../api/queries';
import { Canvas } from '../components/canvas';
import { CustomersPanel } from '../components/customers-panel';
import { PublishDialog, StopDialog } from '../components/lifecycle-dialogs';
import { SettingsPanel } from '../components/settings-panel';
import { StepPanel, type EditorContext } from '../components/step-panel';
import { editorMessages as m } from '../lib/editor-messages';
import { failureOf, problemText, type Problem } from '../lib/errors';
import { insertStep, removeStep, setConfig, stepNumbers } from '../lib/graph';
import { startKey, STATE_TONES } from '../lib/labels';
import { automationsMessages } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/');

type Panel = 'settings' | 'problems' | 'customers' | null;
type Change = Partial<
  Pick<
    JourneyVersion,
    'graph' | 're_entry_policy' | 're_entry_cooldown_seconds' | 'exit_conditions'
  >
>;

/** F19 §12.0.3 the step editor: the canvas, the step's side panel and the lifecycle buttons. */
export function AutomationEditorPage() {
  useNamespaces(['campaigns']);
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const { journeyId } = params;
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const queryClient = useQueryClient();
  const [technical] = useTechnicalDetails(api, environmentId);
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const granted = (permission: string) => can(dashboard.permissions, permission);
  const writable = granted('automations:write');
  const client: ApiClientOptions = api;
  const target = { ...client, environmentId };

  const journey = useQuery(automationQuery(client, environmentId, journeyId));
  // Without the right to change it, the live version is all there is to show.
  const draft = useQuery({
    ...draftQuery(client, environmentId, journeyId),
    enabled: writable,
  });
  const problems = useQuery(problemsQuery(client, environmentId, journeyId));
  const emails = useQuery(emailsQuery(client, environmentId));
  const discounts = useQuery({
    ...discountsQuery(client, environmentId),
    enabled: granted('discounts:read'),
  });

  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [dialog, setDialog] = useState<'publish' | 'stop' | null>(null);
  const [failure, setFailure] = useState<{ message: string; problems: Problem[] } | null>(null);
  const fail = (error: unknown) => {
    const found = failureOf(error);
    setFailure({ message: found.message ?? t(m.failed), problems: found.problems });
    setDialog(null);
  };
  const refresh = () => queryClient.invalidateQueries();

  const save = useMutation({
    mutationFn: (change: Change & { expected_version: number }) =>
      callOperation(target, journeyDraftSave, { id: journeyId, ...change }),
    onSuccess: (saved) => {
      queryClient.setQueryData(draftQuery(client, environmentId, journeyId).queryKey, saved);
    },
    onError: fail,
    onSettled: refresh,
  });
  const publish = useMutation({
    mutationFn: (migration_policy: 'keep' | 'exit_all') =>
      callOperation(target, journeyPublish, { id: journeyId, migration_policy }),
    onSuccess: () => {
      setDialog(null);
    },
    onError: fail,
    onSettled: refresh,
  });
  const pause = useMutation({
    mutationFn: () => callOperation(target, journeyPause, { id: journeyId }),
    onError: fail,
    onSettled: refresh,
  });
  const resume = useMutation({
    mutationFn: () => callOperation(target, journeyResume, { id: journeyId }),
    onError: fail,
    onSettled: refresh,
  });
  const stop = useMutation({
    mutationFn: (mode: 'let_finish' | 'exit_all') =>
      callOperation(target, journeyStop, { id: journeyId, mode }),
    onSuccess: () => {
      setDialog(null);
    },
    onError: fail,
    onSettled: refresh,
  });

  if (journey.isError) return <ErrorPanel error={journey.error} />;
  if (writable && draft.isError && !(draft.error instanceof ApiRequestError)) {
    return <ErrorPanel error={draft.error} />;
  }
  const item = journey.data;
  const version = (writable ? draft.data : item?.active_version) ?? null;
  if (item && !writable && !version) {
    // There is no live version to show, and the unpublished one needs the right to change it.
    return (
      <>
        <PageHeader title={item.name} />
        <p className="text-muted-fg px-4 py-2 text-sm">{t(m.readOnly)}</p>
      </>
    );
  }
  if (!item || !version) return null;

  const over = item.status === 'stopped' || item.status === 'archived';
  const disabled = !writable || over || save.isPending;
  const change = (next: Change) => {
    setFailure(null);
    save.mutate({ ...next, expected_version: version.version });
  };
  const graph = version.graph;
  const numbers = stepNumbers(graph);
  // Every flow ends somewhere: the end of a path is a technical note, not a problem to fix.
  const found = [...(problems.data?.errors ?? []), ...(problems.data?.warnings ?? [])].filter(
    (problem) => technical || problem.code !== 'JRN_DANGLING_PORT',
  );
  const marks = new Map<string, 'error' | 'warning'>();
  for (const problem of found) {
    if (!problem.node_id) continue;
    if (problem.severity === 'error') marks.set(problem.node_id, 'error');
    else if (!marks.has(problem.node_id)) marks.set(problem.node_id, 'warning');
  }
  const errorCount = problems.data?.errors.length ?? 0;
  const node = graph.nodes.find((candidate) => candidate.id === selected);
  const unpublished = item.has_draft && item.active_version_number !== null;
  const publishable =
    granted('automations:publish') &&
    !over &&
    (item.status === 'draft' || item.has_draft) &&
    errorCount === 0;
  const context: EditorContext = {
    client,
    environmentId,
    currencies: [...new Set(dashboard.channels.map((channel) => channel.currency))],
    languages: dashboard.content_locales,
    technical,
    disabled,
    discounts: granted('discounts:read'),
    sendTest: granted('templates:write'),
  };

  return (
    <>
      <PageHeader
        title={item.name}
        actions={
          <>
            <Button
              onClick={() => {
                setPanel('problems');
              }}
            >
              {t(m.problems, { count: found.length })}
            </Button>
            <Button
              onClick={() => {
                setPanel('settings');
              }}
            >
              {t(m.settings)}
            </Button>
            <Button
              onClick={() => {
                setPanel('customers');
              }}
            >
              {t(m.customers)}
            </Button>
            {granted('automations:publish') && item.status === 'active' ? (
              <Button
                disabled={pause.isPending}
                onClick={() => {
                  pause.mutate();
                }}
              >
                {t(m.pause)}
              </Button>
            ) : null}
            {granted('automations:publish') && item.status === 'paused' ? (
              <Button
                disabled={resume.isPending}
                onClick={() => {
                  resume.mutate();
                }}
              >
                {t(m.resume)}
              </Button>
            ) : null}
            {granted('automations:publish') &&
            (item.status === 'active' || item.status === 'paused') ? (
              <Button
                onClick={() => {
                  setDialog('stop');
                }}
              >
                {t(m.stop)}
              </Button>
            ) : null}
            {granted('automations:publish') && !over ? (
              <Button
                variant="primary"
                disabled={!publishable}
                onClick={() => {
                  setFailure(null);
                  setDialog('publish');
                }}
              >
                {t(item.active_version_number === null ? m.publish : m.publishChanges)}
              </Button>
            ) : null}
          </>
        }
      >
        <Link
          to="/$orgSlug/$storeSlug/$envSlug/campaigns"
          params={params}
          search={{ tab: 'automations' }}
          className="text-muted-fg text-sm underline underline-offset-4"
        >
          {t(m.back)}
        </Link>
        {granted('messages:read') ? (
          <Link
            to="/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/results"
            params={params}
            className="text-muted-fg text-sm underline underline-offset-4"
          >
            {t(resultsMessages.title)}
          </Link>
        ) : null}
        <StatusBadge tone={STATE_TONES[item.status] ?? 'neutral'}>
          {t(automationsMessages.state[item.status])}
        </StatusBadge>
        {unpublished ? <StatusBadge tone="warn">{t(m.draftChanges)}</StatusBadge> : null}
      </PageHeader>
      {writable ? null : <p className="text-muted-fg px-4 py-2 text-sm">{t(m.readOnly)}</p>}
      {failure ? (
        <div role="alert" className="text-bad-fg border-border border-b px-4 py-2 text-sm">
          {failure.problems.length === 0 ? (
            failure.message
          ) : (
            <ul>
              {[...new Set(failure.problems.map((problem) => problem.code))].map((code) => {
                const text = problemText(code);
                return <li key={code}>{text ? t(text) : failure.message}</li>;
              })}
            </ul>
          )}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <Canvas
          graph={graph}
          startsWhen={startKey(version.trigger_config)}
          names={{
            email: (id) => emails.data?.items.find((e) => e.id === id)?.name,
            discount: (id) => discounts.data?.items.find((d) => d.id === id)?.name,
          }}
          selected={selected}
          marks={marks}
          readOnly={disabled}
          onSelect={setSelected}
          onInsert={(from, port, type) => {
            const next = insertStep(graph, from, port, type);
            change({ graph: next.graph });
            setSelected(next.id);
          }}
        />
      </div>

      <Sheet
        open={node !== undefined && node.type !== 'trigger'}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title={t(m.step, { number: (node && numbers.get(node.id)) ?? 0 })}
      >
        {node ? (
          <StepPanel
            key={node.id}
            node={node}
            context={context}
            onConfig={(config) => {
              change({ graph: setConfig(graph, node.id, config) });
            }}
            onRemove={() => {
              change({ graph: removeStep(graph, node.id) });
              setSelected(null);
            }}
          />
        ) : null}
      </Sheet>
      <Sheet
        open={panel === 'settings'}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
        title={t(m.settings)}
      >
        <SettingsPanel
          client={client}
          environmentId={environmentId}
          version={version}
          disabled={disabled}
          messaging={granted('messages:read')}
          onSave={(next) => {
            change(next);
            setPanel(null);
          }}
        />
      </Sheet>
      <Sheet
        open={panel === 'problems'}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
        title={t(m.problemsTitle)}
      >
        {found.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.noProblems)}</p>
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            {(['error', 'warning'] as const).map((severity) => {
              const list = found.filter((problem) => problem.severity === severity);
              if (list.length === 0) return null;
              return (
                <div key={severity} className="flex flex-col gap-2">
                  {severity === 'warning' ? <h3 className="font-medium">{t(m.notes)}</h3> : null}
                  <ul className="flex flex-col gap-2">
                    {list.map((problem) => {
                      const text = problemText(problem.code);
                      const at = problem.node_id ? numbers.get(problem.node_id) : undefined;
                      return (
                        <li key={`${problem.code}-${problem.node_id ?? ''}`}>
                          <Button
                            variant="secondary"
                            className="h-auto! w-full flex-col items-start! py-2 text-left whitespace-normal!"
                            onClick={() => {
                              setPanel(null);
                              setSelected(problem.node_id);
                            }}
                          >
                            {at === undefined ? null : (
                              <span className="text-muted-fg text-xs">
                                {t(m.step, { number: at })}
                              </span>
                            )}
                            <span className="font-normal">{text ? t(text) : problem.code}</span>
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </Sheet>
      <Sheet
        open={panel === 'customers'}
        onOpenChange={(open) => {
          if (!open) setPanel(null);
        }}
        title={t(m.customersTitle)}
      >
        <CustomersPanel
          client={client}
          environmentId={environmentId}
          journeyId={journeyId}
          technical={technical}
        />
      </Sheet>
      {dialog === 'publish' ? (
        <PublishDialog
          live={item.active_version_number !== null}
          busy={publish.isPending}
          confirmLabel={t(item.active_version_number === null ? m.publish : m.publishChanges)}
          onClose={() => {
            setDialog(null);
          }}
          onConfirm={(policy) => {
            publish.mutate(policy);
          }}
        />
      ) : null}
      {dialog === 'stop' ? (
        <StopDialog
          busy={stop.isPending}
          confirmLabel={t(m.stop)}
          onClose={() => {
            setDialog(null);
          }}
          onConfirm={(mode) => {
            stop.mutate(mode);
          }}
        />
      ) : null}
    </>
  );
}
