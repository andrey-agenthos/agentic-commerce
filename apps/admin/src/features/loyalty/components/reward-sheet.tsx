import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  LOYALTY_REWARD_TYPE_VALUES,
  loyaltyRewardCreate,
  loyaltyRewardUpdate,
  variantList,
  type LoyaltyReward,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker, ImageField } from '../../../shared/inputs';
import { Button, Checkbox, Input, Select, Sheet, Textarea, useToast } from '../../../shared/ui';
import { loyaltyTiersQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;
type RewardType = (typeof LOYALTY_REWARD_TYPE_VALUES)[number];
type LimitPeriod = NonNullable<LoyaltyReward['limit_period']>;
const LIMIT_PERIODS: readonly LimitPeriod[] = ['day', 'week', 'month', 'year', 'lifetime'];
const VALUE_TYPES: readonly RewardType[] = ['fixed_amount_off', 'gift_card', 'store_credit'];
/** Rewards that are a code in the account or a discount at checkout (`redeem_in`). */
const CODE_TYPES: readonly RewardType[] = [
  'fixed_amount_off',
  'percent_off',
  'free_shipping',
  'free_product',
];

/** The products a free-product reward lets the member choose from. */
function VariantPicker({
  client,
  label,
  ids,
  onChange,
}: {
  client: ApiClientOptions & { environmentId: string };
  label: string;
  ids: string[];
  onChange: (ids: string[]) => void;
}) {
  const find = async (input: { search?: string; filter?: string }) =>
    (await callOperation(client, variantList, { first: 20, ...input })).items;
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const names = useQuery({
    queryKey: ['loyalty-reward-products', client.environmentId, 'names', ids],
    queryFn: () => find({ filter: JSON.stringify({ id: { in: ids } }) }),
    enabled: ids.length > 0,
    placeholderData: (previous) => previous,
  });
  const nameOf = new Map((names.data ?? []).map((item) => [item.id, item.display_name]));
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <EntityPicker
        label={label}
        multiple
        value={ids.map((id) => ({ id, label: nameOf.get(id) ?? id }))}
        queryKey={['loyalty-reward-products', client.environmentId]}
        search={async (search) =>
          (await find({ search })).map((item) => ({
            id: item.id,
            label: item.display_name,
            secondary: item.sku ?? undefined,
          }))
        }
        onChange={(options) => {
          onChange(options.map((option) => option.id));
        }}
      />
    </div>
  );
}

/** The reward editor (side sheet), in the program's liability currency. */
export function RewardSheet({
  environmentId,
  currency,
  timeZone,
  reward,
  onClose,
}: {
  environmentId: string;
  currency: string;
  timeZone: string;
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
  const [redeemIn, setRedeemIn] = useState<LoyaltyReward['redeem_in']>(reward?.redeem_in ?? 'both');
  const [products, setProducts] = useState<string[]>(reward?.free_product_variant_ids ?? []);
  const [maxDiscount, setMaxDiscount] = useState(
    reward?.max_discount_by_currency?.[currency] ?? '',
  );
  const [limitPeriod, setLimitPeriod] = useState<LimitPeriod>(reward?.limit_period ?? 'lifetime');
  const [minTier, setMinTier] = useState(
    reward?.min_tier_rank == null ? '' : String(reward.min_tier_rank),
  );
  const [startsAt, setStartsAt] = useState(reward?.starts_at ?? '');
  const [endsAt, setEndsAt] = useState(reward?.ends_at ?? '');
  const [active, setActive] = useState(reward?.status !== 'inactive');
  const [image, setImage] = useState<string | null>(reward?.image_asset_id ?? null);
  const [problem, setProblem] = useState<string | null>(null);
  const tiers = useQuery(loyaltyTiersQuery(api, environmentId));
  const codeReward = CODE_TYPES.includes(type);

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
      ...(limit.trim() === '' ? { limit_period: null } : { limit_period: limitPeriod }),
      stock_total: optionalInt(stock),
      ...(type === 'percent_off'
        ? {
            max_discount_by_currency:
              maxDiscount.trim() === '' ? null : { [currency]: maxDiscount.trim() },
          }
        : {}),
      ...(type === 'free_product' ? { free_product_variant_ids: products } : {}),
      ...(codeReward ? { redeem_in: redeemIn } : {}),
      min_tier_rank: optionalInt(minTier),
      starts_at: startsAt === '' ? null : startsAt,
      ends_at: endsAt === '' ? null : endsAt,
      status: active ? ('active' as const) : ('inactive' as const),
      image_asset_id: image,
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
            options={LOYALTY_REWARD_TYPE_VALUES.map((item) => ({
              value: item,
              label: t(m.rewards.type[item]),
            }))}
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
        <ImageField
          label={t(m.rewards.field.image)}
          client={client}
          value={image}
          onChange={setImage}
          disabled={false}
        />
        {type === 'free_product' ? (
          <VariantPicker
            client={client}
            label={t(m.rewards.field.products)}
            ids={products}
            onChange={setProducts}
          />
        ) : null}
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
          {type === 'percent_off' ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.maxDiscount, { currency })}
              <Input
                inputMode="decimal"
                value={maxDiscount}
                onChange={(event) => {
                  setMaxDiscount(event.target.value);
                }}
              />
            </label>
          ) : null}
          {codeReward ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.redeemIn)}
              <Select
                aria-label={t(m.rewards.field.redeemIn)}
                value={redeemIn}
                onValueChange={(next) => {
                  setRedeemIn(next as LoyaltyReward['redeem_in']);
                }}
                options={(['both', 'checkout', 'account'] as const).map((item) => ({
                  value: item,
                  label: t(m.rewards.redeemIn[item]),
                }))}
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
          {limit.trim() === '' ? null : (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rules.field.capPeriod)}
              <Select
                aria-label={t(m.rules.field.capPeriod)}
                value={limitPeriod}
                onValueChange={(next) => {
                  setLimitPeriod(next as LimitPeriod);
                }}
                options={LIMIT_PERIODS.map((item) => ({
                  value: item,
                  label: t(m.rules.period[item]),
                }))}
              />
            </label>
          )}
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
          {(tiers.data ?? []).length > 0 ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.rewards.field.minTier)}
              <Select
                aria-label={t(m.rewards.field.minTier)}
                value={minTier}
                onValueChange={setMinTier}
                options={[
                  { value: '', label: t(m.rewards.everyTier) },
                  ...(tiers.data ?? []).map((tier) => ({
                    value: String(tier.rank),
                    label: tier.name,
                  })),
                ]}
              />
            </label>
          ) : null}
          <DateTimeInput
            mode="datetime"
            label={t(m.rules.field.startsAt)}
            timeZone={timeZone}
            value={startsAt}
            onChange={setStartsAt}
          />
          <DateTimeInput
            mode="datetime"
            label={t(m.rules.field.endsAt)}
            timeZone={timeZone}
            value={endsAt}
            onChange={setEndsAt}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={active}
            onCheckedChange={(checked) => {
              setActive(checked);
            }}
          />
          {t(m.rewards.field.active)}
        </label>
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
        {reward ? <TranslationsLink entityType="loyalty_reward" entityId={reward.id} /> : null}
        {problem ? (
          <p role="alert" className="text-danger text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
