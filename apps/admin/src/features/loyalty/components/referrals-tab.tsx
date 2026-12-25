import { callOperation } from '@commerce/api-client';
import {
  referralApprove,
  referralProgramActivate,
  referralProgramCreate,
  referralProgramPause,
  referralProgramUpdate,
  referralReject,
  type Referral,
  type ReferralProgram,
  type ReferralReward,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Input, Select, Switch, useToast } from '../../../shared/ui';
import { referralProgramQuery, referralsQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;
type RefereeType = 'none' | 'points' | 'store_credit';

/**
 * F20 §12 referrals (part 1): the referral program (rewards, minimum order, cap, window) with
 * activate and pause, and the referrals with the review queue (approve, reject).
 */
export function ReferralsTab({
  environmentId,
  currency,
  canWrite,
  canReview,
}: {
  environmentId: string;
  currency: string;
  canWrite: boolean;
  canReview: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const program = useQuery(referralProgramQuery(api, environmentId));
  const [onlyHeld, setOnlyHeld] = useState(false);
  const referrals = useQuery(referralsQuery(api, environmentId, onlyHeld ? 'on_hold' : null));
  const [rejecting, setRejecting] = useState<Referral | null>(null);

  const change = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  if (program.isPending) return null;
  const current = program.data ?? null;
  const items = referrals.data ?? [];
  return (
    <div className="flex flex-col gap-6" data-testid="loyalty-referrals">
      {current === null && !canWrite ? (
        <p className="text-muted-fg text-sm">{t(m.referrals.none)}</p>
      ) : (
        <ProgramForm
          environmentId={environmentId}
          currency={currency}
          program={current}
          canWrite={canWrite}
        />
      )}
      {current !== null && canWrite ? (
        <div className="flex items-center gap-2">
          <span className="text-sm">
            {t(m.referrals.statusLabel)} {t(m.referrals.status[current.status])}
          </span>
          {current.status === 'active' ? (
            <Button
              onClick={() => {
                void change(() => callOperation(client, referralProgramPause, {}));
              }}
            >
              {t(m.referrals.pause)}
            </Button>
          ) : (
            <Button
              variant="primary"
              onClick={() => {
                void change(() => callOperation(client, referralProgramActivate, {}));
              }}
            >
              {t(m.referrals.activate)}
            </Button>
          )}
        </div>
      ) : null}
      {current === null ? null : (
        <section className="flex flex-col gap-2" data-testid="loyalty-referral-list">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">{t(m.referrals.title)}</h2>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={onlyHeld} onCheckedChange={setOnlyHeld} />
              {t(m.referrals.onlyHeld)}
            </label>
          </div>
          {items.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.referrals.empty)}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg text-left">
                  <th className="py-1 font-normal">{t(m.referrals.column.date)}</th>
                  <th className="py-1 font-normal">{t(m.referrals.column.code)}</th>
                  <th className="py-1 font-normal">{t(m.referrals.column.friend)}</th>
                  <th className="py-1 font-normal">{t(m.referrals.column.score)}</th>
                  <th className="py-1 font-normal">{t(m.referrals.column.status)}</th>
                  <th className="py-1 font-normal" />
                </tr>
              </thead>
              <tbody>
                {items.map((referral) => (
                  <tr key={referral.id} className="border-border border-t">
                    <td className="py-1.5">{format.dateTime(referral.created_at)}</td>
                    <td className="py-1.5 font-mono">{referral.code}</td>
                    <td className="py-1.5">{referral.referee_email ?? '—'}</td>
                    <td className="num py-1.5">{format.number(referral.fraud_score)}</td>
                    <td className="py-1.5">
                      {t(m.referrals.referralStatus[referral.status])}
                      {referral.rejected_reason
                        ? ` · ${t(m.referrals.reason[referral.rejected_reason])}`
                        : ''}
                    </td>
                    <td className="flex justify-end gap-1 py-1.5">
                      {canReview && referral.status === 'on_hold' ? (
                        <Button
                          onClick={() => {
                            void change(() =>
                              callOperation(client, referralApprove, { id: referral.id }),
                            );
                          }}
                        >
                          {t(m.referrals.approve)}
                        </Button>
                      ) : null}
                      {canReview &&
                      ['pending', 'awaiting_qualification', 'on_hold', 'qualified'].includes(
                        referral.status,
                      ) ? (
                        <Button
                          onClick={() => {
                            setRejecting(referral);
                          }}
                        >
                          {t(m.referrals.reject)}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
      <ConfirmDialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
        title={t(m.referrals.rejectTitle)}
        body={t(m.referrals.rejectBody)}
        confirmLabel={t(m.referrals.reject)}
        destructive
        onConfirm={() => {
          const id = rejecting?.id;
          setRejecting(null);
          if (id) void change(() => callOperation(client, referralReject, { id }));
        }}
      />
    </div>
  );
}

function refereeTypeOf(reward: ReferralReward | undefined): RefereeType {
  return reward?.type === 'points' || reward?.type === 'store_credit' ? reward.type : 'none';
}

/** The program settings; creates the program when there is none. */
function ProgramForm({
  environmentId,
  currency,
  program,
  canWrite,
}: {
  environmentId: string;
  currency: string;
  program: ReferralProgram | null;
  canWrite: boolean;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const referrer = program?.referrer_reward;
  const referee = program?.referee_reward;
  const [referrerPoints, setReferrerPoints] = useState(
    referrer?.type === 'points' ? String(referrer.points) : '500',
  );
  const [refereeType, setRefereeType] = useState<RefereeType>(refereeTypeOf(referee));
  const [refereeValue, setRefereeValue] = useState(
    referee?.type === 'points'
      ? String(referee.points)
      : referee?.type === 'store_credit'
        ? (referee.amount_by_currency[currency] ?? '')
        : '',
  );
  const [minOrder, setMinOrder] = useState(program?.min_order_by_currency?.[currency] ?? '');
  const [cap, setCap] = useState(String(program?.max_rewards_per_referrer ?? ''));
  const [days, setDays] = useState(String(program?.qualification_window_days ?? 60));
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const refereeReward: ReferralReward =
      refereeType === 'points'
        ? { type: 'points', points: Math.trunc(Number(refereeValue)) }
        : refereeType === 'store_credit'
          ? { type: 'store_credit', amount_by_currency: { [currency]: refereeValue.trim() } }
          : { type: 'none' };
    const body = {
      referrer_reward: { type: 'points' as const, points: Math.trunc(Number(referrerPoints)) },
      referee_reward: refereeReward,
      min_order_by_currency: minOrder.trim() === '' ? null : { [currency]: minOrder.trim() },
      max_rewards_per_referrer: cap.trim() === '' ? null : Math.trunc(Number(cap)),
      cap_period: cap.trim() === '' ? null : ('year' as const),
      qualification_window_days: Math.trunc(Number(days)),
    };
    try {
      if (program) {
        await callOperation(client, referralProgramUpdate, {
          ...body,
          expected_version: program.version,
        });
      } else {
        await callOperation(client, referralProgramCreate, body);
      }
      show({ message: t(m.referrals.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  return (
    <form
      className="flex max-w-xl flex-col gap-3"
      data-testid="loyalty-referral-form"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {program === null ? <p className="text-sm">{t(m.referrals.intro)}</p> : null}
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.referrerPoints)}
          <Input
            required
            type="number"
            min={1}
            disabled={!canWrite}
            value={referrerPoints}
            onChange={(event) => {
              setReferrerPoints(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.refereeType)}
          <Select
            aria-label={t(m.referrals.field.refereeType)}
            value={refereeType}
            disabled={!canWrite}
            onValueChange={(next) => {
              setRefereeType(next as RefereeType);
            }}
            options={(['store_credit', 'points', 'none'] as const).map((value) => ({
              value,
              label: t(m.referrals.refereeType[value]),
            }))}
          />
        </label>
        {refereeType === 'none' ? null : (
          <label className="flex flex-col gap-1 text-sm">
            {refereeType === 'points'
              ? t(m.referrals.field.refereePoints)
              : t(m.referrals.field.refereeAmount, { currency })}
            <Input
              required
              inputMode="decimal"
              disabled={!canWrite}
              value={refereeValue}
              onChange={(event) => {
                setRefereeValue(event.target.value);
              }}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.minOrder, { currency })}
          <Input
            inputMode="decimal"
            disabled={!canWrite}
            value={minOrder}
            onChange={(event) => {
              setMinOrder(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.cap)}
          <Input
            type="number"
            min={1}
            disabled={!canWrite}
            value={cap}
            onChange={(event) => {
              setCap(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.referrals.field.days)}
          <Input
            type="number"
            min={1}
            max={365}
            disabled={!canWrite}
            value={days}
            onChange={(event) => {
              setDays(event.target.value);
            }}
          />
        </label>
      </div>
      {program ? <TranslationsLink entityType="referral_program" entityId={program.id} /> : null}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {canWrite ? (
        <div>
          <Button type="submit" variant="primary">
            {program ? t(m.referrals.save) : t(m.referrals.create)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
