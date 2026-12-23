import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_REWARD_TYPE_VALUES,
  loyaltyRedemptionCancel,
  loyaltyRedemptionMarkFulfilled,
  loyaltyRewardArchive,
  loyaltyRewardCreate,
  loyaltyRewardUpdate,
  type LoyaltyProgram,
  type LoyaltyRedemption,
  type LoyaltyReward,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Input,
  Select,
  Sheet,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { loyaltyRedemptionsQuery, loyaltyRewardsQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
type RewardType = (typeof LOYALTY_REWARD_TYPE_VALUES)[number];
const VALUE_TYPES: readonly RewardType[] = ['fixed_amount_off', 'gift_card', 'store_credit'];

/**
 * F20 §12.7 rewards and redemptions (part 1): the catalog with its editor and archive, and the
 * latest redemptions with fulfilment of custom rewards and cancelling (points back).
 */
export function RewardsTab({
  environmentId,
  program,
  canWrite,
  canAdjust,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
  canAdjust: boolean;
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

/** The reward editor (side sheet), in the program's liability currency. */
function RewardSheet({
  environmentId,
  currency,
  reward,
  onClose,
}: {
  environmentId: string;
  currency: string;
  reward: LoyaltyReward | null;
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [type, setType] = useState<RewardType>(reward?.reward_type ?? 'fixed_amount_off');
  const [name, setName] = useState(reward?.name ?? '');
  const [description, setDescription] = useState(reward?.description ?? '');
  const [cost, setCost] = useState(String(reward?.points_cost ?? ''));
  const [value, setValue] = useState(reward?.value_by_currency?.[currency] ?? '');
  const [percent, setPercent] = useState(reward?.percent_value ?? '');
  const [minOrder, setMinOrder] = useState(reward?.min_order_by_currency?.[currency] ?? '');
  const [validity, setValidity] = useState(String(reward?.voucher_validity_days ?? 90));
  const [limit, setLimit] = useState(String(reward?.max_per_member ?? ''));
  const [stock, setStock] = useState(String(reward?.stock_total ?? ''));
  const [instructions, setInstructions] = useState(reward?.fulfillment_instructions ?? '');
  const [problem, setProblem] = useState<string | null>(null);
  const codeReward =
    type === 'fixed_amount_off' || type === 'percent_off' || type === 'free_shipping';

  const optionalInt = (text: string) => (text.trim() === '' ? null : Math.trunc(Number(text)));
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const body = {
      name: name.trim(),
      description: description.trim() === '' ? null : description.trim(),
      points_cost: Math.trunc(Number(cost)),
      value_by_currency: VALUE_TYPES.includes(type) ? { [currency]: value.trim() } : null,
      percent_value: type === 'percent_off' ? percent.trim() : null,
      min_order_by_currency:
        codeReward && minOrder.trim() !== '' ? { [currency]: minOrder.trim() } : null,
      ...(codeReward ? { voucher_validity_days: Math.trunc(Number(validity)) } : {}),
      max_per_member: optionalInt(limit),
      stock_total: optionalInt(stock),
      fulfillment_instructions:
        type === 'custom' && instructions.trim() !== '' ? instructions.trim() : null,
    };
    try {
      if (reward) {
        await callOperation(client, loyaltyRewardUpdate, { id: reward.id, ...body });
      } else {
        await callOperation(client, loyaltyRewardCreate, { reward_type: type, ...body });
      }
      show({ message: t(m.rewards.saved) });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  const formId = 'loyalty-reward-form';
  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={reward ? t(m.rewards.editTitle) : t(m.rewards.newTitle)}
      footer={
        <>
          <Button onClick={onClose}>{t(m.rewards.cancel)}</Button>
          <Button type="submit" form={formId} variant="primary">
            {t(m.rewards.save)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        data-testid="loyalty-reward-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.rewards.field.type)}
          <Select
            aria-label={t(m.rewards.field.type)}
            value={type}
            disabled={reward !== null}
            onValueChange={(next) => {
              setType(next as RewardType);
            }}
            options={LOYALTY_REWARD_TYPE_VALUES.filter((item) => item !== 'free_product').map(
              (item) => ({ value: item, label: t(m.rewards.type[item]) }),
            )}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.rewards.field.name)}
          <Input
            required
            maxLength={120}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.rewards.field.description)}
          <Input
            maxLength={1000}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.rewards.field.cost)}
            <Input
              required
              type="number"
              min={1}
              value={cost}
              onChange={(event) => {
                setCost(event.target.value);
              }}
            />
          </label>
          {VALUE_TYPES.includes(type) ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.value, { currency })}
              <Input
                required
                inputMode="decimal"
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                }}
              />
            </label>
          ) : null}
          {type === 'percent_off' ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.percent)}
              <Input
                required
                inputMode="decimal"
                value={percent}
                onChange={(event) => {
                  setPercent(event.target.value);
                }}
              />
            </label>
          ) : null}
          {codeReward ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.minOrder, { currency })}
              <Input
                inputMode="decimal"
                value={minOrder}
                onChange={(event) => {
                  setMinOrder(event.target.value);
                }}
              />
            </label>
          ) : null}
          {codeReward ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.validity)}
              <Input
                type="number"
                min={1}
                max={730}
                value={validity}
                onChange={(event) => {
                  setValidity(event.target.value);
                }}
              />
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-sm">
            {t(m.rewards.field.limit)}
            <Input
              type="number"
              min={1}
              value={limit}
              onChange={(event) => {
                setLimit(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.rewards.field.stock)}
            <Input
              type="number"
              min={0}
              value={stock}
              onChange={(event) => {
                setStock(event.target.value);
              }}
            />
          </label>
        </div>
        {type === 'custom' ? (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.rewards.field.instructions)}
            <Textarea
              rows={3}
              value={instructions}
              onChange={(event) => {
                setInstructions(event.target.value);
              }}
            />
          </label>
        ) : null}
        {problem ? (
          <p role="alert" className="text-danger text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
