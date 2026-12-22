import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyPause,
  journeyPublish,
  journeyResume,
  journeyStop,
  type AnyRecipeSettings,
  type JourneyVersion,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { Network } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { resultsMessages } from '../../results';
import { useNamespaces, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import {
  Button,
  ConfirmDialog,
  ErrorPanel,
  PageHeader,
  Sheet,
  StatusBadge,
  useCollapsedSidebar,
} from '../../../shared/ui';
import { automationQuery, draftQuery, problemsQuery, recipesQuery } from '../api/queries';
import { FIT_VIEW } from '../components/canvas/view-controls';
import { CanvasToolbar } from '../components/canvas-toolbar';
import { CustomersPanel } from '../components/customers-panel';
import { EditorActions, type EditorAction } from '../components/editor-actions';
import { PublishDialog, StopDialog } from '../components/lifecycle-dialogs';
import { SettingsPanel } from '../components/settings-panel';
import { SetupPanel } from '../components/setup-panel';
import { STEP_ICONS } from '../components/step-icons';
import { StepOutputs } from '../components/step-outputs';
import { StepPanel, type EditorContext } from '../components/step-panel';
import { SummaryPanel } from '../components/summary-panel';
import { RemovedNotice, Workspace, type CanvasEdit } from '../components/workspace';
import { useCanvasNames } from '../hooks/use-canvas-names';
import { useDraftEditing, type DraftChange } from '../hooks/use-draft-editing';
import { canvasMessages as c } from '../lib/canvas-messages';
import { editorMessages as m } from '../lib/editor-messages';
import { failureOf, problemText, type Problem } from '../lib/errors';
import { connect, removeStep, setConfig, stepNumbers } from '../lib/graph';
import { startKey, STATE_TONES } from '../lib/labels';
import { automationsMessages } from '../lib/messages';
import { setupPreview } from '../lib/setup-preview';
import { stepLabel } from '../lib/step-texts';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId/');

type Panel = 'settings' | 'problems' | 'customers' | null;

/** F19 §12.0.3 the editor of one automation: its steps on a canvas. */
export function AutomationEditorPage() {
  const { journeyId } = route.useParams();
  return (
    // The header's buttons move the canvas too, so both are inside the provider.
    <ReactFlowProvider key={journeyId}>
      <Editor />
    </ReactFlowProvider>
  );
}

function Editor() {
  useNamespaces(['campaigns']);
  useCollapsedSidebar();
  const t = useT();
  const { fitView } = useReactFlow();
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
  // The short setup of a ready-made automation, until its steps are changed by hand.
  const recipes = useQuery({
    ...recipesQuery(client, environmentId),
    enabled: journey.data !== undefined && journey.data.recipe_key !== null,
  });

  const [selected, setSelected] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [dialog, setDialog] = useState<'publish' | 'stop' | null>(null);
  const [failure, setFailure] = useState<{ message: string; problems: Problem[] } | null>(null);
  const [preview, setPreview] = useState<AnyRecipeSettings | null>(null);
  const [removed, setRemoved] = useState<number | null>(null);
  // A change that would end the short setup, held back until the merchant agrees.
  const [held, setHeld] = useState<(() => void) | null>(null);
  const [detachAccepted, setDetachAccepted] = useState(false);
  const fail = (error: unknown) => {
    const found = failureOf(error);
    setFailure({ message: found.message ?? t(m.failed), problems: found.problems });
    setDialog(null);
  };
  const refresh = () => queryClient.invalidateQueries();

  const editing = useDraftEditing({
    client,
    environmentId,
    journeyId,
    version: draft.data ?? null,
    layout: journey.data?.layout ?? null,
    onError: fail,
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

  const item = journey.data;
  const version: JourneyVersion | null = (writable ? draft.data : item?.active_version) ?? null;
  const recipeState = recipes.data?.items.find((state) => state.journey?.id === journeyId);
  const attached = recipeState !== undefined && item?.recipe_detached === false;
  const previewed =
    preview && attached
      ? setupPreview(recipeState.key, preview, recipeState, version?.graph ?? null)
      : null;
  const percent = preview && 'discount_percent' in preview ? preview.discount_percent : null;
  const names = useCanvasNames(client, environmentId, {
    discounts: granted('discounts:read'),
    percent:
      percent ??
      (typeof recipeState?.settings?.['discount_percent'] === 'number'
        ? recipeState.settings['discount_percent']
        : null),
  });

  if (journey.isError) return <ErrorPanel error={journey.error} />;
  if (writable && draft.isError && !(draft.data as unknown)) {
    return <ErrorPanel error={draft.error} />;
  }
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
  const locked = !writable || over;
  const previewing = previewed !== null;
  const graph = previewed?.graph ?? version.graph;
  const trigger = previewed?.trigger_config ?? version.trigger_config;
  const current = previewing ? null : selected;
  const numbers = stepNumbers(graph);
  // Every flow ends somewhere: the end of a path is a technical note, not a problem to fix.
  const found = [...(problems.data?.errors ?? []), ...(problems.data?.warnings ?? [])].filter(
    (problem) => technical || problem.code !== 'JRN_DANGLING_PORT',
  );
  const marks = new Map<string, 'error' | 'warning'>();
  for (const problem of previewing ? [] : found) {
    if (!problem.node_id) continue;
    if (problem.severity === 'error') marks.set(problem.node_id, 'error');
    else if (!marks.has(problem.node_id)) marks.set(problem.node_id, 'warning');
  }
  const errorCount = problems.data?.errors.length ?? 0;
  const node = graph.nodes.find((candidate) => candidate.id === current);
  const unpublished = item.has_draft && item.active_version_number !== null;
  const publishable =
    granted('automations:publish') &&
    !over &&
    !previewing &&
    !editing.saving &&
    (item.status === 'draft' || item.has_draft) &&
    errorCount === 0;
  const context: EditorContext = {
    client,
    environmentId,
    currencies: [...new Set(dashboard.channels.map((channel) => channel.currency))],
    languages: dashboard.content_locales,
    technical,
    disabled: locked,
    discounts: granted('discounts:read'),
    sendTest: granted('templates:write'),
  };

  /** Changing the steps by hand ends the short setup (BR-F19-67): say so first, once. */
  const guarded = (change: () => void) => {
    setFailure(null);
    if (attached && !detachAccepted) setHeld(() => change);
    else change();
  };
  const edit = (change: CanvasEdit, applied?: () => void) => {
    const run = () => {
      setRemoved(null);
      editing.edit(change);
      applied?.();
    };
    // Moving cards changes no step.
    if (change.graph) guarded(run);
    else run();
  };
  const remove = (id: string) => {
    const next = removeStep(version.graph, id);
    if (next === version.graph) return;
    const others = version.graph.nodes.length - next.nodes.length - 1;
    edit({ graph: next }, () => {
      setSelected(null);
      setRemoved(others > 0 ? others : 0);
    });
  };
  const save = (change: DraftChange) => {
    if (change.graph) {
      guarded(() => {
        editing.save(change);
      });
    } else editing.save(change);
  };
  const travel = (step: () => void) => () => {
    setRemoved(null);
    setFailure(null);
    step();
  };

  const summary = (
    <SummaryPanel
      version={version}
      startsWhen={startKey(trigger)}
      steps={graph.nodes.length - 1}
      problems={found.length}
      onSettings={() => {
        setPanel('settings');
      }}
      onProblems={() => {
        setPanel('problems');
      }}
    />
  );
  const setup = attached && !locked && granted('templates:write');
  const step = node && node.type !== 'trigger' ? node : null;
  const Icon = step ? STEP_ICONS[step.type as keyof typeof STEP_ICONS] : null;

  const running = granted('automations:publish') && item.status === 'active';
  const paused = granted('automations:publish') && item.status === 'paused';
  const open = (next: Panel) => () => {
    setPanel(next);
  };
  const actions: EditorAction[] = [
    ...(locked
      ? []
      : [
          {
            key: 'tidy',
            icon: Network,
            label: t(c.tidy),
            disabled: previewing,
            run: () => {
              edit({ layout: {} });
              requestAnimationFrame(() => {
                void fitView(FIT_VIEW);
              });
            },
          },
        ]),
    { key: 'problems', label: t(m.problems, { count: found.length }), run: open('problems') },
    { key: 'settings', label: t(m.settings), run: open('settings') },
    { key: 'customers', label: t(m.customers), run: open('customers') },
    ...(running
      ? [
          {
            key: 'pause',
            label: t(m.pause),
            disabled: pause.isPending,
            run: () => {
              pause.mutate();
            },
          },
        ]
      : []),
    ...(paused
      ? [
          {
            key: 'resume',
            label: t(m.resume),
            disabled: resume.isPending,
            run: () => {
              resume.mutate();
            },
          },
        ]
      : []),
    ...(running || paused
      ? [
          {
            key: 'stop',
            label: t(m.stop),
            run: () => {
              setDialog('stop');
            },
          },
        ]
      : []),
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={item.name}
        actions={
          <>
            {locked ? null : (
              <CanvasToolbar
                canUndo={editing.canUndo}
                canRedo={editing.canRedo}
                onUndo={travel(editing.undo)}
                onRedo={travel(editing.redo)}
              />
            )}
            <EditorActions actions={actions} />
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
      <Workspace
        graph={graph}
        layout={item.layout}
        startsWhen={startKey(trigger)}
        names={names}
        marks={marks}
        readOnly={locked || previewing}
        movable={!locked && !previewing}
        selected={current}
        onSelect={(id) => {
          if (!previewing) setSelected(id);
        }}
        onEdit={edit}
        onRemove={remove}
        onUndo={travel(editing.undo)}
        onRedo={travel(editing.redo)}
        notice={
          removed === null ? null : <RemovedNotice count={removed} onUndo={travel(editing.undo)} />
        }
        panel={
          <>
            {step && Icon ? (
              <div key={step.id} className="flex flex-col gap-4 text-sm">
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start"
                  onClick={() => {
                    setSelected(null);
                  }}
                >
                  {t(c.nothingSelected)}
                </Button>
                <div className="flex items-center gap-2">
                  <span className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-md">
                    <Icon aria-hidden="true" className="size-4" />
                  </span>
                  <h2 className="flex flex-col font-semibold">
                    <span className="text-muted-fg text-xs font-normal">
                      {t(m.step, { number: numbers.get(step.id) ?? 0 })}
                    </span>
                    {stepLabel(t, step.type)}
                  </h2>
                </div>
                <StepPanel
                  node={step}
                  context={context}
                  onConfig={(config) => {
                    save({ graph: setConfig(version.graph, step.id, config) });
                  }}
                />
                <StepOutputs
                  graph={graph}
                  node={step}
                  disabled={locked}
                  onConnect={(port, to) => {
                    const next = connect(version.graph, step.id, port, to);
                    if (next !== version.graph) edit({ graph: next });
                  }}
                />
                {locked ? null : (
                  <div className="border-border flex flex-col gap-1 border-t pt-4">
                    <Button
                      className="self-start"
                      onClick={() => {
                        remove(step.id);
                      }}
                    >
                      {t(m.removeStep)}
                    </Button>
                    <p className="text-muted-fg text-xs">
                      {t(
                        version.graph.nodes.length -
                          removeStep(version.graph, step.id).nodes.length >
                          1
                          ? c.removeTakes
                          : c.removeJoins,
                      )}
                    </p>
                  </div>
                )}
              </div>
            ) : null}
            {/* Kept while a step is open, so answers typed into the setup are not lost. */}
            {setup ? (
              <div hidden={step !== null}>
                <SetupPanel
                  client={client}
                  environmentId={environmentId}
                  recipe={recipeState.key}
                  state={recipeState}
                  permissions={{
                    write: writable,
                    publish: granted('automations:publish'),
                    templates: granted('templates:write'),
                    results: granted('messages:read'),
                    discounts: granted('discounts:read'),
                    checkoutSettings: granted('checkouts:configure'),
                  }}
                  onPreview={setPreview}
                  onSaved={editing.forget}
                />
              </div>
            ) : step ? null : (
              summary
            )}
          </>
        }
      />
      <ConfirmDialog
        open={held !== null}
        onOpenChange={(open) => {
          if (!open) setHeld(null);
        }}
        title={t(c.detachTitle)}
        body={t(c.detachBody)}
        confirmLabel={t(c.detachConfirm)}
        onConfirm={() => {
          setDetachAccepted(true);
          setHeld(null);
          held?.();
        }}
      />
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
          disabled={locked}
          messaging={granted('messages:read')}
          onSave={(next) => {
            save(next);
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
    </div>
  );
}
