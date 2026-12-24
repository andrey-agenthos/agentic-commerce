import { callOperation } from '@commerce/api-client';
import {
  loyaltyProgramActivate,
  loyaltyProgramArchive,
  loyaltyProgramCreate,
  loyaltyProgramPause,
  loyaltyProgramResume,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyProgramQuery } from '../api/queries';
import { MembersTab } from '../components/members-tab';
import { ReferralsTab } from '../components/referrals-tab';
import { RewardsTab } from '../components/rewards-tab';
import { RulesTab } from '../components/rules-tab';
import { TiersTab } from '../components/tiers-tab';
import { SettingsTab } from '../components/settings-tab';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const STATUS_TONE: Record<LoyaltyProgram['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
  archived: 'neutral',
};
const MEMBER_STATUSES = ['active', 'suspended', 'opted_out', 'closed'] as const;

/** F20 §12: the loyalty program of the environment, its members and settings. */
export function LoyaltyPage() {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: program } = useSuspenseQuery(loyaltyProgramQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'loyalty:write');
  const [tab, setTab] = useState<
    'overview' | 'members' | 'rules' | 'tiers' | 'rewards' | 'referrals' | 'settings'
  >('overview');

  if (program === null) {
    return (
      <>
        <PageHeader title={t(m.title)} />
        <SetupPanel
          environmentId={environmentId}
          canWrite={canWrite}
          currency={dashboard.channels[0]?.currency ?? ''}
        />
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
            {canWrite ? <ProgramActions environmentId={environmentId} program={program} /> : null}
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as typeof tab);
          }}
        >
          <TabsList>
            <TabsTrigger value="overview">{t(m.tab.overview)}</TabsTrigger>
            <TabsTrigger value="members">{t(m.tab.members)}</TabsTrigger>
            <TabsTrigger value="rules">{t(m.tab.rules)}</TabsTrigger>
            <TabsTrigger value="tiers">{t(m.tab.tiers)}</TabsTrigger>
            <TabsTrigger value="rewards">{t(m.tab.rewards)}</TabsTrigger>
            <TabsTrigger value="referrals">{t(m.tab.referrals)}</TabsTrigger>
            <TabsTrigger value="settings">{t(m.tab.settings)}</TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === 'overview' ? <Overview program={program} /> : null}
        {tab === 'members' ? (
          <MembersTab
            environmentId={environmentId}
            program={program}
            canWrite={canWrite}
            canAdjust={can(dashboard.permissions, 'loyalty:adjust_points')}
            canSeePeople={can(dashboard.permissions, 'customers:read')}
          />
        ) : null}
        {tab === 'rules' ? (
          <RulesTab
            environmentId={environmentId}
            program={program}
            canWrite={canWrite}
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
          />
        ) : null}
        {tab === 'referrals' ? (
          <ReferralsTab
            environmentId={environmentId}
            currency={program.liability_currency}
            canWrite={canWrite}
            canReview={can(dashboard.permissions, 'loyalty:manage_referrals')}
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

function Overview({ program }: { program: LoyaltyProgram }) {
  const t = useT();
  const format = useFormat();
  const total = MEMBER_STATUSES.reduce((sum, status) => sum + program.member_counts[status], 0);
  return (
    <div className="flex flex-col gap-4" data-testid="loyalty-overview">
      <p className="text-muted-fg flex gap-3 text-sm">
        <span>
          {program.launched_at === null
            ? t(m.overview.notLaunched)
            : t(m.overview.launched, { date: format.dateTime(program.launched_at) })}
        </span>
        <span>
          {t(m.overview.channels, { count: program.channels.filter((c) => c.is_enabled).length })}
        </span>
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="border-border rounded border p-3">
          <div className="text-muted-fg text-xs">{t(m.overview.members)}</div>
          <div className="num text-xl font-semibold">{format.number(total)}</div>
        </div>
        {MEMBER_STATUSES.map((status) => (
          <div key={status} className="border-border rounded border p-3">
            <div className="text-muted-fg text-xs">{t(m.overview.memberStatus[status])}</div>
            <div className="num text-xl font-semibold">
              {format.number(program.member_counts[status])}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SetupPanel({
  environmentId,
  canWrite,
  currency,
}: {
  environmentId: string;
  canWrite: boolean;
  currency: string;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [name, setName] = useState('');
  const [pointsName, setPointsName] = useState('points');
  const [singular, setSingular] = useState('point');
  const [mode, setMode] = useState<'automatic' | 'opt_in'>('automatic');
  const [liabilityCurrency, setLiabilityCurrency] = useState(currency);
  const [pointValue, setPointValue] = useState('0.01');
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      await callOperation({ ...api, environmentId }, loyaltyProgramCreate, {
        name: name.trim(),
        points_name: pointsName.trim(),
        points_name_singular: singular.trim(),
        enrollment_mode: mode,
        liability_currency: liabilityCurrency.trim().toUpperCase(),
        liability_point_value_amount: pointValue.trim(),
      });
      show({ message: t(m.setup.created) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  if (!canWrite) {
    return <EmptyPanel title={t(m.setup.title)} body={t(m.setup.noAccess)} />;
  }
  return (
    <div className="flex flex-col gap-4 p-6">
      <EmptyPanel title={t(m.setup.title)} body={t(m.setup.body)} />
      <form
        className="mx-auto flex w-full max-w-lg flex-col gap-3"
        data-testid="loyalty-setup"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setup.name)}
          <Input
            required
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.setup.pointsName)}
            <Input
              required
              value={pointsName}
              onChange={(event) => {
                setPointsName(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.setup.pointsNameSingular)}
            <Input
              required
              value={singular}
              onChange={(event) => {
                setSingular(event.target.value);
              }}
            />
          </label>
        </div>
        <p className="text-muted-fg text-xs">{t(m.setup.preview, { name: pointsName })}</p>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setup.enrollment)}
          <Select
            aria-label={t(m.setup.enrollment)}
            value={mode}
            onValueChange={(value) => {
              setMode(value as typeof mode);
            }}
            options={[
              { value: 'automatic', label: t(m.setup.enrollmentAutomatic) },
              { value: 'opt_in', label: t(m.setup.enrollmentOptIn) },
            ]}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.setup.currency)}
            <Input
              required
              maxLength={3}
              value={liabilityCurrency}
              onChange={(event) => {
                setLiabilityCurrency(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.setup.pointValue)}
            <Input
              required
              inputMode="decimal"
              value={pointValue}
              onChange={(event) => {
                setPointValue(event.target.value);
              }}
            />
          </label>
        </div>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.setup.create)}
          </Button>
        </div>
      </form>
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
