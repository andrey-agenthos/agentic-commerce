import { callOperation } from '@commerce/api-client';
import {
  loyaltyRedemptionCancel,
  loyaltyRedemptionMarkFulfilled,
  loyaltyRewardArchive,
  type LoyaltyProgram,
  type LoyaltyRedemption,
  type LoyaltyReward,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, useToast } from '../../../shared/ui';
import { loyaltyRedemptionsQuery, loyaltyRewardsQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { RewardSheet } from './reward-sheet';

const m = loyaltyMessages;

/**
 * F20 §12.7 rewards and redemptions (part 1): the catalog with its editor and archive, and the
 * latest redemptions with fulfilment of custom rewards and cancelling (points back).
 */
export function RewardsTab({
  environmentId,
  program,
  canWrite,
  canAdjust,
  timeZone,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
  canAdjust: boolean;
  timeZone: string;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const rewards = useQuery(loyaltyRewardsQuery(api, environmentId));
  const redemptions = useQuery(loyaltyRedemptionsQuery(api, environmentId));
  const [editing, setEditing] = useState<LoyaltyReward | 'new' | null>(null);
  const [archiving, setArchiving] = useState<LoyaltyReward | null>(null);
  const [cancelling, setCancelling] = useState<LoyaltyRedemption | null>(null);
  const currency = program.liability_currency;

  const change = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };
  const valueOf = (reward: LoyaltyReward) => {
    if (reward.reward_type === 'percent_off') {
      return t(m.rewards.percent, { value: reward.percent_value ?? '' });
    }
    const amount = reward.value_by_currency?.[currency];
    return amount === undefined ? '—' : format.money(amount, currency);
  };

  const items = rewards.data ?? [];
  const latest = redemptions.data ?? [];
  return (
    <div className="flex flex-col gap-6" data-testid="loyalty-rewards">
      <section className="flex flex-col gap-3">
        {canWrite && program.status !== 'archived' ? (
          <div>
            <Button
              onClick={() => {
                setEditing('new');
              }}
            >
              {t(m.rewards.add)}
            </Button>
          </div>
        ) : null}
        {items.length === 0 ? <p className="text-muted-fg text-sm">{t(m.rewards.empty)}</p> : null}
        {items.length > 0 ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.rewards.column.name)}</th>
                <th className="py-1 font-normal">{t(m.rewards.column.type)}</th>
                <th className="py-1 font-normal">{t(m.rewards.column.cost)}</th>
                <th className="py-1 font-normal">{t(m.rewards.column.value)}</th>
                <th className="py-1 font-normal">{t(m.rewards.column.redeemed)}</th>
                <th className="py-1 font-normal">{t(m.rewards.column.status)}</th>
                <th className="py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {items.map((reward) => (
                <tr key={reward.id} className="border-border border-t">
                  <td className="py-1.5">{reward.name}</td>
                  <td className="py-1.5">{t(m.rewards.type[reward.reward_type])}</td>
                  <td className="num py-1.5">
                    {t(m.rewards.points, { points: format.number(reward.points_cost) })}
                  </td>
                  <td className="num py-1.5">{valueOf(reward)}</td>
                  <td className="num py-1.5">
                    {reward.stock_total === null
                      ? format.number(reward.redeemed_count)
                      : t(m.rewards.stock, {
                          count: format.number(reward.redeemed_count),
                          stock: format.number(reward.stock_total),
                        })}
                  </td>
                  <td className="py-1.5">{t(m.rewards.status[reward.status])}</td>
                  <td className="flex justify-end gap-1 py-1.5">
                    {canWrite ? (
                      <Button
                        onClick={() => {
                          setEditing(reward);
                        }}
                      >
                        {t(m.rewards.edit)}
                      </Button>
                    ) : null}
                    {canWrite ? (
                      <Button
                        onClick={() => {
                          setArchiving(reward);
                        }}
                      >
                        {t(m.rewards.archive)}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>
      <section className="flex flex-col gap-2" data-testid="loyalty-redemptions">
        <h2 className="text-sm font-medium">{t(m.redemptions.title)}</h2>
        {latest.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.redemptions.empty)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.redemptions.column.date)}</th>
                <th className="py-1 font-normal">{t(m.redemptions.column.reward)}</th>
                <th className="py-1 font-normal">{t(m.redemptions.column.points)}</th>
                <th className="py-1 font-normal">{t(m.redemptions.column.status)}</th>
                <th className="py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {latest.map((redemption) => (
                <tr key={redemption.id} className="border-border border-t">
                  <td className="py-1.5">{format.dateTime(redemption.created_at)}</td>
                  <td className="py-1.5">{redemption.reward_name ?? '—'}</td>
                  <td className="num py-1.5">{format.number(redemption.points)}</td>
                  <td className="py-1.5">{t(m.redemptions.status[redemption.status])}</td>
                  <td className="flex justify-end gap-1 py-1.5">
                    {canWrite && redemption.status === 'pending_fulfillment' ? (
                      <Button
                        onClick={() => {
                          void change(() =>
                            callOperation(client, loyaltyRedemptionMarkFulfilled, {
                              id: redemption.id,
                            }),
                          );
                        }}
                      >
                        {t(m.redemptions.fulfil)}
                      </Button>
                    ) : null}
                    {canAdjust &&
                    (redemption.status === 'pending_fulfillment' ||
                      (redemption.status === 'issued' &&
                        redemption.redemption_type === 'account_voucher')) ? (
                      <Button
                        onClick={() => {
                          setCancelling(redemption);
                        }}
                      >
                        {t(m.redemptions.cancel)}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {editing === null ? null : (
        <RewardSheet
          environmentId={environmentId}
          currency={currency}
          timeZone={timeZone}
          reward={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) setArchiving(null);
        }}
        title={t(m.rewards.archiveTitle)}
        body={t(m.rewards.archiveBody)}
        confirmLabel={t(m.rewards.archive)}
        destructive
        onConfirm={() => {
          const id = archiving?.id;
          setArchiving(null);
          if (id) void change(() => callOperation(client, loyaltyRewardArchive, { id }));
        }}
      />
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(open) => {
          if (!open) setCancelling(null);
        }}
        title={t(m.redemptions.cancelTitle)}
        body={t(m.redemptions.cancelBody)}
        confirmLabel={t(m.redemptions.cancel)}
        destructive
        onConfirm={() => {
          const id = cancelling?.id;
          setCancelling(null);
          if (id) {
            void change(() =>
              callOperation(client, loyaltyRedemptionCancel, {
                id,
                reason: t(m.redemptions.cancelReason),
              }),
            );
          }
        }}
      />
    </div>
  );
}
