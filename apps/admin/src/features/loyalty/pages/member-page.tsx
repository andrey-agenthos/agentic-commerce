import { callOperation } from '@commerce/api-client';
import {
  loyaltyMemberOptOut,
  loyaltyMemberReactivate,
  loyaltyMemberRecalculate,
  loyaltyMemberSetTier,
  loyaltyMemberSuspend,
  type LoyaltyMember,
  type LoyaltyTier,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DatePicker,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyMemberQuery, loyaltyProgramQuery, loyaltyTiersQuery } from '../api/queries';
import {
  BalancePanel,
  LedgerPanel,
  LotsPanel,
  RedemptionsPanel,
  ReferralsPanel,
  TierPanel,
  useMemberLots,
} from '../components/member-panels';
import { customerLabel, SuspendDialog } from '../components/members-tab';
import { AdjustPointsDialog } from '../components/points-dialogs';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/loyalty/members/$memberId');
const TONE: Record<LoyaltyMember['status'], StatusTone> = {
  active: 'ok',
  suspended: 'warn',
  opted_out: 'neutral',
  closed: 'neutral',
};
type Pending = 'adjust' | 'tier' | 'suspend' | 'opt_out' | null;

/** F20 §12.4 member detail: header with actions, balance, tier, ledger, lots, redemptions, referrals. */
export function LoyaltyMemberPage() {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: program } = useSuspenseQuery(loyaltyProgramQuery(api, environmentId));
  const { data: member } = useSuspenseQuery(
    loyaltyMemberQuery(api, environmentId, params.memberId),
  );
  const tiers = useQuery(loyaltyTiersQuery(api, environmentId));
  const lots = useMemberLots(environmentId, member.id);
  const [pending, setPending] = useState<Pending>(null);
  const canWrite = can(dashboard.permissions, 'loyalty:write');
  const canAdjust = can(dashboard.permissions, 'loyalty:adjust_points');
  const canSeePeople = can(dashboard.permissions, 'customers:read');
  const live = member.status === 'active' || member.status === 'suspended';

  // §12.11: `a` opens Adjust points on the member page (outside text fields).
  useEffect(() => {
    if (!canAdjust || !live) return undefined;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target !== null &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (event.key === 'a' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing) {
        setPending((current) => current ?? 'adjust');
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [canAdjust, live]);

  const run = async (action: () => Promise<unknown>, done = m.members.changed) => {
    try {
      await action();
      show({ message: t(done) });
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };
  const back = () => {
    void router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/loyalty',
      params,
      search: { tab: 'members' },
    });
  };

  if (program === null) {
    return (
      <>
        <PageHeader title={t(m.title)} />
        <EmptyPanel title={t(m.setup.title)} body={t(m.setup.body)} />
      </>
    );
  }
  const tierList: LoyaltyTier[] = tiers.data ?? [];
  const writable = canWrite && program.status !== 'archived';

  return (
    <>
      <PageHeader
        title={customerLabel(member)}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={back}>
              {t(m.member.back)}
            </Button>
            <StatusBadge tone={TONE[member.status]}>
              {t(m.overview.memberStatus[member.status])}
            </StatusBadge>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button>{t(m.member.actions)}</Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canAdjust && live ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      setPending('adjust');
                    }}
                  >
                    {t(m.members.adjust)}
                  </DropdownMenuItem>
                ) : null}
                {writable && live && tierList.length > 0 ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      setPending('tier');
                    }}
                  >
                    {t(m.member.setTier)}
                  </DropdownMenuItem>
                ) : null}
                {writable && member.status === 'active' ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      setPending('suspend');
                    }}
                  >
                    {t(m.members.suspend)}
                  </DropdownMenuItem>
                ) : null}
                {writable && member.status === 'suspended' ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      void run(() =>
                        callOperation(client, loyaltyMemberReactivate, { id: member.id }),
                      );
                    }}
                  >
                    {t(m.members.reactivate)}
                  </DropdownMenuItem>
                ) : null}
                {writable && member.status === 'active' ? (
                  <DropdownMenuItem
                    destructive
                    onSelect={() => {
                      setPending('opt_out');
                    }}
                  >
                    {t(m.members.optOut)}
                  </DropdownMenuItem>
                ) : null}
                {canWrite ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      void run(
                        () => callOperation(client, loyaltyMemberRecalculate, { id: member.id }),
                        m.member.recalculated,
                      );
                    }}
                  >
                    {t(m.member.recalculate)}
                  </DropdownMenuItem>
                ) : null}
                {canSeePeople ? (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onSelect={() => {
                        void router.navigate({
                          to: '/$orgSlug/$storeSlug/$envSlug/customers/$customerId',
                          params: { ...params, customerId: member.customer_id },
                        });
                      }}
                    >
                      {t(m.member.viewCustomer)}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
      <div className="flex flex-col gap-4 p-6" data-testid="loyalty-member">
        <p className="text-muted-fg flex flex-wrap gap-x-4 text-xs">
          <span>{t(m.member.enrolled, { date: format.date(member.enrolled_at) })}</span>
          {member.suspended_reason === null ? null : (
            <span>{t(m.member.suspendedFor, { reason: member.suspended_reason })}</span>
          )}
        </p>
        <div className="grid gap-4 lg:grid-cols-2">
          <BalancePanel member={member} program={program} lots={lots.data ?? []} />
          <TierPanel
            environmentId={environmentId}
            member={member}
            program={program}
            tiers={tierList}
          />
        </div>
        <LedgerPanel environmentId={environmentId} member={member} lots={lots.data ?? []} />
        <LotsPanel lots={lots.data ?? []} />
        <div className="grid gap-4 lg:grid-cols-2">
          <RedemptionsPanel
            environmentId={environmentId}
            member={member}
            canWrite={canWrite}
            canAdjust={canAdjust}
          />
          <ReferralsPanel environmentId={environmentId} member={member} />
        </div>
      </div>
      {pending === 'adjust' ? (
        <AdjustPointsDialog
          environmentId={environmentId}
          member={member}
          pointsName={program.points_name}
          onClose={() => {
            setPending(null);
          }}
        />
      ) : null}
      {pending === 'tier' ? (
        <SetTierDialog
          member={member}
          tiers={tierList}
          onClose={() => {
            setPending(null);
          }}
          onSubmit={async (input) => {
            await callOperation(client, loyaltyMemberSetTier, { id: member.id, ...input });
            show({ message: t(m.setTier.done) });
            await queryClient.invalidateQueries();
            setPending(null);
          }}
        />
      ) : null}
      {pending === 'suspend' ? (
        <SuspendDialog
          onClose={() => {
            setPending(null);
          }}
          onSubmit={(reason) => {
            setPending(null);
            void run(() => callOperation(client, loyaltyMemberSuspend, { id: member.id, reason }));
          }}
        />
      ) : null}
      <ConfirmDialog
        open={pending === 'opt_out'}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={t(m.members.optOutTitle)}
        body={t(m.members.optOutBody)}
        confirmLabel={t(m.members.optOut)}
        destructive
        onConfirm={() => {
          setPending(null);
          void run(
            () => callOperation(client, loyaltyMemberOptOut, { id: member.id }),
            m.member.optOutDone,
          );
        }}
      />
    </>
  );
}

const isoDay = (date: Date) => date.toISOString().slice(0, 10);

/** BR-F20-43 set tier: an active tier locked until a day from today up to 3 years ahead. */
function SetTierDialog({
  member,
  tiers,
  onClose,
  onSubmit,
}: {
  member: LoyaltyMember;
  tiers: readonly LoyaltyTier[];
  onClose: () => void;
  onSubmit: (input: { tier_id: string; locked_until: string; note?: string }) => Promise<void>;
}) {
  const t = useT();
  const today = new Date();
  const latest = new Date(today);
  latest.setUTCFullYear(latest.getUTCFullYear() + 3);
  const inYear = new Date(today);
  inYear.setUTCFullYear(inYear.getUTCFullYear() + 1);
  const [tierId, setTierId] = useState(
    tiers.find((tier) => tier.id !== member.tier_id && tier.status === 'active')?.id ?? '',
  );
  const [lockedUntil, setLockedUntil] = useState(isoDay(inYear));
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const submit = async () => {
    setProblem(null);
    if (lockedUntil === '' || lockedUntil < isoDay(today) || lockedUntil > isoDay(latest)) {
      setProblem(t(m.setTier.badDate));
      return;
    }
    try {
      await onSubmit({
        tier_id: tierId,
        locked_until: lockedUntil,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      });
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.setTier.title)}
      footer={
        <Button
          variant="primary"
          disabled={tierId === ''}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.setTier.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3" data-testid="loyalty-set-tier">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.tier)}
          <Select
            aria-label={t(m.setTier.tier)}
            value={tierId}
            onValueChange={setTierId}
            options={tiers
              .filter((tier) => tier.status === 'active')
              .map((tier) => ({ value: tier.id, label: tier.name }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.lockedUntil)}
          <DatePicker
            aria-label={t(m.setTier.lockedUntil)}
            value={lockedUntil}
            onChange={setLockedUntil}
          />
        </label>
        <p className="text-muted-fg text-xs">{t(m.setTier.lockHint)}</p>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setTier.note)}
          <Input
            maxLength={500}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
