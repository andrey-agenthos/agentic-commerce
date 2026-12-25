import { callOperation } from '@commerce/api-client';
import {
  loyaltyProgramActivate,
  loyaltyProgramArchive,
  loyaltyProgramPause,
  loyaltyProgramResume,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyProgramQuery } from '../api/queries';
import { HistoryDaysField } from '../components/history-days-field';
import { MembersTab } from '../components/members-tab';
import { OverviewTab } from '../components/overview-tab';
import { ReportsTab } from '../components/reports-tab';
import { ReferralsTab } from '../components/referrals-tab';
import { RewardsTab } from '../components/rewards-tab';
import { RulesTab } from '../components/rules-tab';
import { TiersTab } from '../components/tiers-tab';
import { SettingsTab } from '../components/settings-tab';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { historyDaysOf, type SetupTemplate } from '../lib/program-draft';
import { LOYALTY_TABS, type LoyaltyTab } from '../lib/search';

const m = loyaltyMessages;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/loyalty/');

const STATUS_TONE: Record<LoyaltyProgram['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
  archived: 'neutral',
};

/** F20 §12: the loyalty program of the environment, its members and settings. */
export function LoyaltyPage() {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: program } = useSuspenseQuery(loyaltyProgramQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'loyalty:write');
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = route.useParams();
  const tab: LoyaltyTab = search.tab ?? 'overview';

  if (program === null) {
    return (
      <>
        <PageHeader title={t(m.title)} />
        <TemplatePanel canWrite={canWrite} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge tone={STATUS_TONE[program.status]}>
              {t(m.status[program.status])}
            </StatusBadge>
            {canWrite && program.status === 'draft' ? (
              <Button
                onClick={() => {
                  void router.navigate({
                    to: '/$orgSlug/$storeSlug/$envSlug/loyalty/setup',
                    params,
                    search: { step: 2 },
                  });
                }}
              >
                {t(m.templates.continue)}
              </Button>
            ) : null}
            {canWrite ? <ProgramActions environmentId={environmentId} program={program} /> : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = LOYALTY_TABS.find((entry) => entry === value) ?? 'overview';
            // Member filters belong to the members tab; another tab starts clean.
            void navigate({ search: next === 'overview' ? {} : { tab: next } });
          }}
        >
          <TabsList>
            <TabsTrigger value="overview">{t(m.tab.overview)}</TabsTrigger>
            <TabsTrigger value="members">{t(m.tab.members)}</TabsTrigger>
            <TabsTrigger value="rules">{t(m.tab.rules)}</TabsTrigger>
            <TabsTrigger value="tiers">{t(m.tab.tiers)}</TabsTrigger>
            <TabsTrigger value="rewards">{t(m.tab.rewards)}</TabsTrigger>
            <TabsTrigger value="referrals">{t(m.tab.referrals)}</TabsTrigger>
            <TabsTrigger value="reports">{t(m.tab.reports)}</TabsTrigger>
            <TabsTrigger value="settings">{t(m.tab.settings)}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === 'overview' ? (
          <OverviewTab environmentId={environmentId} program={program} />
        ) : null}
        {tab === 'members' ? (
          <MembersTab
            environmentId={environmentId}
            program={program}
            filters={search}
            onFilters={(filters) => {
              void navigate({ search: { ...filters, tab: 'members' }, replace: true });
            }}
            canWrite={canWrite}
            canAdjust={can(dashboard.permissions, 'loyalty:adjust_points')}
            canExport={can(dashboard.permissions, 'loyalty:export')}
            canSeePeople={can(dashboard.permissions, 'customers:read')}
          />
        ) : null}
        {tab === 'rules' ? (
          <RulesTab
            environmentId={environmentId}
            program={program}
            canWrite={canWrite}
            canSeeOrders={can(dashboard.permissions, 'orders:read')}
            channels={dashboard.channels}
            timeZone={dashboard.store_settings.timezone}
          />
        ) : null}
        {tab === 'tiers' ? (
          <TiersTab environmentId={environmentId} program={program} canWrite={canWrite} />
        ) : null}
        {tab === 'rewards' ? (
          <RewardsTab
            environmentId={environmentId}
            program={program}
            canWrite={canWrite}
            canAdjust={can(dashboard.permissions, 'loyalty:adjust_points')}
            timeZone={dashboard.store_settings.timezone}
          />
        ) : null}
        {tab === 'referrals' ? (
          <ReferralsTab
            environmentId={environmentId}
            program={program}
            channels={dashboard.channels}
            canWrite={canWrite}
            canReview={can(dashboard.permissions, 'loyalty:manage_referrals')}
            canSeePeople={can(dashboard.permissions, 'customers:read')}
          />
        ) : null}
        {tab === 'reports' ? (
          <ReportsTab
            environmentId={environmentId}
            canSeeLiability={can(dashboard.permissions, 'analytics:read')}
          />
        ) : null}
        {tab === 'settings' ? (
          <SettingsTab
            environmentId={environmentId}
            program={program}
            channels={dashboard.channels}
            canWrite={canWrite}
          />
        ) : null}
      </div>
    </>
  );
}

/** §12.1 empty state: the headline and the template cards that open the wizard. */
function TemplatePanel({ canWrite }: { canWrite: boolean }) {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  if (!canWrite) {
    return <EmptyPanel title={t(m.setup.title)} body={t(m.setup.noAccess)} />;
  }
  const cards: { template: SetupTemplate; title: string; body: string }[] = [
    { template: 'simple', title: t(m.templates.simple), body: t(m.templates.simpleBody) },
    { template: 'tiered', title: t(m.templates.tiered), body: t(m.templates.tieredBody) },
    { template: 'vip_spend', title: t(m.templates.vip_spend), body: t(m.templates.vip_spendBody) },
    { template: 'scratch', title: t(m.templates.scratch), body: t(m.templates.scratchBody) },
  ];
  return (
    <div className="flex flex-col gap-4 p-6" data-testid="loyalty-templates">
      <EmptyPanel title={t(m.setup.title)} body={t(m.setup.body)} />
      <h2 className="text-center text-sm font-semibold">{t(m.templates.heading)}</h2>
      <div className="mx-auto grid w-full max-w-4xl grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map((card) => (
          <div
            key={card.template}
            className="border-border bg-panel flex flex-col gap-2 rounded-lg border p-4"
          >
            <h3 className="text-sm font-semibold">{card.title}</h3>
            <p className="text-muted-fg grow text-xs">{card.body}</p>
            <Button
              aria-label={t(m.templates.use, { template: card.title })}
              variant={card.template === 'scratch' ? 'secondary' : 'primary'}
              onClick={() => {
                void router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/loyalty/setup',
                  params,
                  search: { template: card.template },
                });
              }}
            >
              {card.title}
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}

type Pending = 'activate' | 'pause' | 'archive' | null;

function ProgramActions({
  environmentId,
  program,
}: {
  environmentId: string;
  program: LoyaltyProgram;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [pending, setPending] = useState<Pending>(null);
  const [backfill, setBackfill] = useState(true);
  const [historyDays, setHistoryDays] = useState('');
  const [force, setForce] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
      await queryClient.invalidateQueries();
      return true;
    } catch (error) {
      const problem = problemOf(error);
      const listed = problem.details['problems'];
      if (Array.isArray(listed)) {
        setProblems(listed.map(String));
        setPending('activate');
      } else if (problem.code === 'DEPENDENCY') {
        show({
          message: t(m.action.membersHoldPoints, {
            count: Number(problem.details['members_with_points'] ?? 0),
          }),
        });
      } else {
        show({ message: problem.message ?? t(m.failed) });
      }
      return false;
    }
  };

  const activate = async () => {
    setProblems([]);
    let enrolled = 0;
    const done = await run(async () => {
      const result = await callOperation(client, loyaltyProgramActivate, {
        backfill_existing_customers: backfill,
        backfill_historical_orders_days: backfill ? historyDaysOf(historyDays) : 0,
      });
      enrolled = result.enrolled_count;
    });
    if (done) {
      setPending(null);
      show({ message: t(m.action.activated, { count: enrolled }) });
    }
  };

  const problemLabel = (code: string) =>
    code === 'no_enabled_channel' || code === 'liability_value_missing'
      ? t(m.action.problem[code])
      : code;

  return (
    <>
      {program.status === 'draft' ? (
        <Button
          variant="primary"
          onClick={() => {
            setProblems([]);
            setPending('activate');
          }}
        >
          {t(m.action.activate)}
        </Button>
      ) : null}
      {program.status === 'active' ? (
        <Button
          onClick={() => {
            setPending('pause');
          }}
        >
          {t(m.action.pause)}
        </Button>
      ) : null}
      {program.status === 'paused' ? (
        <Button
          onClick={() => {
            void run(() => callOperation(client, loyaltyProgramResume, {})).then((done) => {
              if (done) show({ message: t(m.action.done) });
            });
          }}
        >
          {t(m.action.resume)}
        </Button>
      ) : null}
      {program.status === 'active' || program.status === 'paused' ? (
        <Button
          variant="danger-outline"
          onClick={() => {
            setForce(false);
            setPending('archive');
          }}
        >
          {t(m.action.archive)}
        </Button>
      ) : null}
      <Dialog
        open={pending === 'activate'}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t(m.action.activateTitle)}
        description={t(m.action.activateBody)}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              void activate();
            }}
          >
            {t(m.action.activate)}
          </Button>
        }
      >
        {program.enrollment_mode === 'automatic' ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={backfill}
              onCheckedChange={(checked) => {
                setBackfill(checked);
              }}
            />
            {t(m.action.backfill)}
          </label>
        ) : null}
        {program.enrollment_mode === 'automatic' && backfill ? (
          <HistoryDaysField value={historyDays} onChange={setHistoryDays} />
        ) : null}
        {problems.length === 0 ? null : (
          <div role="alert" className="text-bad-fg text-sm">
            <p>{t(m.action.blocked)}</p>
            <ul className="list-disc pl-5">
              {problems.map((code) => (
                <li key={code}>{problemLabel(code)}</li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        open={pending === 'pause'}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t(m.action.pauseTitle)}
        body={t(m.action.pauseBody)}
        confirmLabel={t(m.action.pause)}
        onConfirm={() => {
          void run(() => callOperation(client, loyaltyProgramPause, {})).then((done) => {
            if (done) show({ message: t(m.action.done) });
          });
        }}
      />
      <Dialog
        open={pending === 'archive'}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t(m.action.archiveTitle)}
        description={t(m.action.archiveBody)}
        footer={
          <Button
            variant="danger"
            onClick={() => {
              setPending(null);
              void run(() => callOperation(client, loyaltyProgramArchive, { force })).then(
                (done) => {
                  if (done) show({ message: t(m.action.done) });
                },
              );
            }}
          >
            {t(m.action.archive)}
          </Button>
        }
      >
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={force}
            onCheckedChange={(checked) => {
              setForce(checked);
            }}
          />
          {t(m.action.archiveForce)}
        </label>
      </Dialog>
    </>
  );
}
