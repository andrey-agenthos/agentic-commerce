import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  channelPriceRuleActivate,
  channelPriceRuleCreate,
  channelPriceRuleDeactivate,
  channelPriceRuleDelete,
  channelPriceRulePause,
  channelPriceRuleResume,
  channelPriceRuleRun,
  channelPriceRuleRunDiff,
  channelPriceRuleUpdate,
  type ChannelPriceRuleRun,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { channelPriceRuleQuery } from '../api/queries';
import { RuleForm, valuesOf, type RuleIntent, type RulePayload } from '../components/rule-form';
import { RuleLocks } from '../components/rule-locks';
import { RULE_TONE, pausedReason } from './channel-pricing-page';
import { RuleRuns, RUN_TONE } from '../components/rule-runs';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';
import { downloadText } from '../lib/download';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/$ruleId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const TABS = ['rule', 'locks', 'runs'] as const;
type Tab = (typeof TABS)[number];

/** The first API error as one line, or the generic failure. */
function problemOf(error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : fallback;
}

/** The outcome of a run, with its diff download. */
function RunNotice({
  run,
  client,
  onProblem,
}: {
  run: ChannelPriceRuleRun;
  client: ApiClientOptions;
  onProblem: (problem: string) => void;
}) {
  const t = useT();
  return (
    <div role="status" className="border-border flex items-center gap-3 rounded-md border p-3">
      <StatusBadge tone={RUN_TONE[run.status]}>{t(m.runs.statuses[run.status])}</StatusBadge>
      <span className="num text-sm">
        {t(m.detail.runResult, {
          status: t(m.runs.statuses[run.status]),
          evaluated: run.counts.evaluated,
          updated: run.counts.updated,
          locked: run.counts.skipped_locked,
          margin: run.counts.flagged_margin + run.counts.skipped_margin,
        })}
      </span>
      {run.has_diff ? (
        <Button
          className="ml-auto"
          onClick={() => {
            callOperation(client, channelPriceRuleRunDiff, { id: run.id })
              .then((file) => {
                downloadText(file.filename, file.content, file.content_type);
              })
              .catch((error: unknown) => {
                onProblem(problemOf(error, t(m.detail.actionFailed)));
              });
          }}
        >
          {t(m.detail.downloadDiff)}
        </Button>
      ) : null}
    </div>
  );
}

/** A new channel price rule (F12 §12.10): saved as a draft, then optionally dry run or activated. */
export function ChannelPriceRuleCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [problem, setProblem] = useState<string | null>(null);

  const create = async (payload: RulePayload, intent: RuleIntent) => {
    setProblem(null);
    try {
      const created = await callOperation(client, channelPriceRuleCreate, payload);
      if (intent === 'activate') {
        await callOperation(client, channelPriceRuleActivate, { id: created.id });
      }
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing/$ruleId',
        params: { ...params, ruleId: created.id },
        search: intent === 'dry_run' ? { tab: 'runs' } : {},
      });
      if (intent === 'dry_run') {
        await callOperation(client, channelPriceRuleRun, { id: created.id, dry_run: true });
      }
    } catch (error) {
      setProblem(problemOf(error, t(m.detail.actionFailed)));
    }
  };

  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <div className="flex flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <RuleForm
          channels={dashboard.channels}
          intents={['save', 'dry_run', 'activate']}
          onSubmit={create}
          client={client}
        />
      </div>
    </>
  );
}

/** A channel price rule (F12 §12.10): editor with preview, status actions, Locks and Runs. */
export function ChannelPriceRulePage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { ruleId, ...params } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: rule } = useSuspenseQuery(channelPriceRuleQuery(api, environmentId, ruleId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite =
    can(dashboard.permissions, 'price_lists:write') && can(dashboard.permissions, 'products:write');
  const [problem, setProblem] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<ChannelPriceRuleRun | null>(null);
  const [confirming, setConfirming] = useState(false);
  const tab: Tab = search.tab ?? 'rule';

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error, t(m.detail.actionFailed)));
    }
  };
  const runNow = (dryRun: boolean) =>
    run(async () => {
      setLastRun(
        await callOperation(client, channelPriceRuleRun, { id: rule.id, dry_run: dryRun }),
      );
    });

  const save = (payload: RulePayload, intent: RuleIntent) =>
    run(async () => {
      const { source_channel_id, target_channel_id, ...fields } = payload;
      await callOperation(client, channelPriceRuleUpdate, {
        id: rule.id,
        expected_version: rule.version,
        ...fields,
        ...(rule.status === 'draft' ? { source_channel_id, target_channel_id } : {}),
      });
      if (intent === 'dry_run') {
        setLastRun(
          await callOperation(client, channelPriceRuleRun, { id: rule.id, dry_run: true }),
        );
      }
      if (intent === 'activate') {
        const result = await callOperation(client, channelPriceRuleActivate, { id: rule.id });
        setLastRun(result.run);
      }
    });

  const status = rule.status;
  const guard = status === 'paused' && rule.paused_reason === 'RATE_GUARD';
  const actions: { key: string; label: MessageDescriptor; show: boolean; run: () => void }[] = [
    {
      key: 'run',
      label: m.detail.run,
      show: status === 'active',
      run: () => {
        void runNow(false);
      },
    },
    {
      key: 'pause',
      label: m.detail.pause,
      show: status === 'active',
      run: () => {
        void run(() => callOperation(client, channelPriceRulePause, { id: rule.id }));
      },
    },
    {
      key: 'resume',
      label: guard ? m.detail.resumeWithRate : m.detail.resume,
      show: status === 'paused',
      run: () => {
        void run(async () => {
          const result = await callOperation(client, channelPriceRuleResume, {
            id: rule.id,
            ...(guard ? { confirm_rate: true } : {}),
          });
          setLastRun(result.run);
        });
      },
    },
    {
      key: 'deactivate',
      label: m.detail.deactivate,
      show: status !== 'draft',
      run: () => {
        void run(() => callOperation(client, channelPriceRuleDeactivate, { id: rule.id }));
      },
    },
    {
      key: 'delete',
      label: m.detail.delete,
      show: status !== 'active',
      run: () => {
        setConfirming(true);
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={rule.name}
        actions={
          canWrite ? (
            <div className="flex gap-2">
              {actions
                .filter((action) => action.show)
                .map((action) => (
                  <Button key={action.key} onClick={action.run}>
                    {t(action.label)}
                  </Button>
                ))}
            </div>
          ) : null
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge tone={RULE_TONE[status]}>{t(m.statuses[status])}</StatusBadge>
          <span className="text-muted-fg num text-sm">
            {t(m.currencyPair, { source: rule.source_currency, target: rule.target_currency })}
          </span>
        </div>
        {guard ? (
          <p
            role="status"
            className="border-border bg-warn-bg text-warn-fg rounded-md border p-3 text-sm"
          >
            {t(m.detail.rateGuardBanner, {
              from: rule.last_rate ?? t(m.none),
              to: rule.current_rate ?? t(m.none),
            })}
          </p>
        ) : status === 'paused' && rule.paused_reason ? (
          <p role="status" className="border-border rounded-md border p-3 text-sm">
            {t(m.detail.pausedBanner, { reason: pausedReason(rule.paused_reason, t) })}
          </p>
        ) : null}
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = TABS.find((item) => item === value) ?? 'rule';
            void navigate({ search: { tab: next } });
          }}
        >
          <TabsList>
            {TABS.map((item) => (
              <TabsTrigger key={item} value={item}>
                {t(m.detail.tabs[item])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {lastRun ? <RunNotice run={lastRun} client={client} onProblem={setProblem} /> : null}
        {tab === 'rule' ? (
          <RuleForm
            key={rule.version}
            initial={valuesOf(rule)}
            channels={dashboard.channels}
            channelsLocked={status !== 'draft'}
            currentRate={rule.current_rate}
            readOnly={!canWrite}
            intents={status === 'draft' ? ['save', 'dry_run', 'activate'] : ['save', 'dry_run']}
            onSubmit={save}
            client={client}
            ruleId={rule.id}
          />
        ) : null}
        {tab === 'locks' ? (
          <RuleLocks
            client={api}
            environmentId={environmentId}
            channelId={rule.target_channel_id}
            readOnly={!canWrite}
            run={run}
          />
        ) : null}
        {tab === 'runs' ? (
          <RuleRuns client={api} environmentId={environmentId} ruleId={rule.id} run={run} />
        ) : null}
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void run(async () => {
            await callOperation(client, channelPriceRuleDelete, { id: rule.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/price-lists/channel-pricing',
              params,
            });
          });
        }}
      />
    </>
  );
}
