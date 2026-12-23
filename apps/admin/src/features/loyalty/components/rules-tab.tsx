import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_EARN_RULE_TYPE_VALUES,
  loyaltyEarnRuleCreate,
  loyaltyEarnRuleDelete,
  loyaltyEarnRuleUpdate,
  productList,
  type LoyaltyEarnRule,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Input,
  Select,
  Sheet,
  Switch,
  useToast,
} from '../../../shared/ui';
import { loyaltyEarnRulesQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
type RuleType = (typeof LOYALTY_EARN_RULE_TYPE_VALUES)[number];
type Mode = LoyaltyEarnRule['award_mode'];

/** F20 §12.5 earn rules (part 1): the list, the active switch, the rule editor and delete. */
export function RulesTab({
  environmentId,
  program,
  canWrite,
  timeZone,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
  timeZone: string;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const rules = useQuery(loyaltyEarnRulesQuery(api, environmentId));
  const [editing, setEditing] = useState<LoyaltyEarnRule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<LoyaltyEarnRule | null>(null);

  const change = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  const award = (rule: LoyaltyEarnRule) => {
    if (rule.is_system) return t(m.rules.system);
    if (rule.award_mode === 'multiplier')
      return t(m.rules.multiplier, { value: rule.multiplier ?? '' });
    if (rule.award_mode === 'fixed')
      return t(m.rules.fixed, { points: format.number(rule.points_fixed ?? 0) });
    return t(m.rules.perUnit, { rate: rule.points_per_unit_override ?? '' });
  };
  const window = (rule: LoyaltyEarnRule) => {
    if (rule.starts_at && rule.ends_at) {
      return t(m.rules.between, {
        from: format.dateTime(rule.starts_at),
        to: format.dateTime(rule.ends_at),
      });
    }
    if (rule.starts_at) return t(m.rules.from, { date: format.dateTime(rule.starts_at) });
    if (rule.ends_at) return t(m.rules.until, { date: format.dateTime(rule.ends_at) });
    return t(m.rules.always);
  };

  const items = rules.data ?? [];
  return (
    <div className="flex flex-col gap-3" data-testid="loyalty-rules">
      {canWrite && program.status !== 'archived' ? (
        <div>
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            {t(m.rules.add)}
          </Button>
        </div>
      ) : null}
      {items.length <= 1 ? <p className="text-muted-fg text-sm">{t(m.rules.empty)}</p> : null}
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.rules.column.name)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.type)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.award)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.window)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.awarded)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.active)}</th>
            <th className="py-1 font-normal" />
          </tr>
        </thead>
        <tbody>
          {items.map((rule) => (
            <tr key={rule.id} className="border-border border-t">
              <td className="py-1.5">{rule.name}</td>
              <td className="py-1.5">{t(m.rules.type[rule.rule_type])}</td>
              <td className="py-1.5">{award(rule)}</td>
              <td className="py-1.5">{window(rule)}</td>
              <td className="num py-1.5">
                {rule.budget_points_total === null
                  ? t(m.rules.awarded, {
                      points: format.number(rule.awarded_points_total),
                      count: format.number(rule.awarded_count),
                    })
                  : t(m.rules.budget, {
                      points: format.number(rule.awarded_points_total),
                      budget: format.number(rule.budget_points_total),
                    })}
              </td>
              <td className="py-1.5">
                <Switch
                  aria-label={t(m.rules.column.active)}
                  checked={rule.is_active}
                  disabled={!canWrite || rule.is_system}
                  onCheckedChange={(checked) => {
                    void change(() =>
                      callOperation(client, loyaltyEarnRuleUpdate, {
                        id: rule.id,
                        is_active: checked,
                      }),
                    );
                  }}
                />
              </td>
              <td className="flex justify-end gap-1 py-1.5">
                {canWrite ? (
                  <Button
                    onClick={() => {
                      setEditing(rule);
                    }}
                  >
                    {t(m.rules.edit)}
                  </Button>
                ) : null}
                {canWrite && !rule.is_system ? (
                  <Button
                    onClick={() => {
                      setDeleting(rule);
                    }}
                  >
                    {t(m.rules.delete)}
                  </Button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {editing === null ? null : (
        <RuleSheet
          environmentId={environmentId}
          currency={program.liability_currency}
          timeZone={timeZone}
          rule={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.rules.deleteTitle)}
        body={t(m.rules.deleteBody)}
        confirmLabel={t(m.rules.delete)}
        destructive
        onConfirm={() => {
          const id = deleting?.id;
          setDeleting(null);
          if (id) void change(() => callOperation(client, loyaltyEarnRuleDelete, { id }));
        }}
      />
    </div>
  );
}

type Products = { include?: { product_ids?: string[] } };
type ReviewConditions = {
  min_rating?: number;
  min_body_length?: number;
  require_verified_purchase?: boolean;
};
type CapPeriod = NonNullable<LoyaltyEarnRule['cap_period']>;
const CAP_PERIODS: CapPeriod[] = ['day', 'week', 'month', 'year', 'lifetime'];

/** The rule editor (side sheet): award, products, schedule, limits and availability. */
function RuleSheet({
  environmentId,
  currency,
  timeZone,
  rule,
  onClose,
}: {
  environmentId: string;
  currency: string;
  timeZone: string;
  rule: LoyaltyEarnRule | null;
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const system = rule?.is_system ?? false;
  const [name, setName] = useState(rule?.name ?? '');
  const [description, setDescription] = useState(rule?.description ?? '');
  const [type, setType] = useState<RuleType>(rule?.rule_type ?? 'purchase');
  const [mode, setMode] = useState<Mode>(rule?.award_mode ?? 'multiplier');
  const [points, setPoints] = useState(String(rule?.points_fixed ?? ''));
  const [multiplier, setMultiplier] = useState(rule?.multiplier ?? '2');
  const [rate, setRate] = useState(rule?.points_per_unit_override ?? '');
  const [scope, setScope] = useState<'order' | 'line'>(rule?.scope ?? 'order');
  const initialProducts =
    (rule?.conditions.products as Products | undefined)?.include?.product_ids ?? [];
  const [products, setProducts] = useState<PickerOption[]>(
    initialProducts.map((id) => ({ id, label: id })),
  );
  const [stacking, setStacking] = useState<'max' | 'multiply'>(rule?.stacking ?? 'max');
  const [minOrder, setMinOrder] = useState(rule?.conditions.min_order_amount?.[currency] ?? '');
  const [startsAt, setStartsAt] = useState(rule?.starts_at ?? '');
  const [endsAt, setEndsAt] = useState(rule?.ends_at ?? '');
  const [budget, setBudget] = useState(String(rule?.budget_points_total ?? ''));
  const [immediate, setImmediate] = useState(rule ? rule.pending_override === 'immediate' : false);
  const [expiry, setExpiry] = useState(String(rule?.expiry_months_override ?? ''));
  const [storefront, setStorefront] = useState(rule?.show_in_storefront ?? true);
  const review = (rule?.conditions.review ?? {}) as ReviewConditions;
  const [minRating, setMinRating] = useState(String(review.min_rating ?? ''));
  const [minLength, setMinLength] = useState(String(review.min_body_length ?? ''));
  const [verified, setVerified] = useState(review.require_verified_purchase === true);
  const [capCount, setCapCount] = useState(String(rule?.cap_count_per_member ?? ''));
  const [capPeriod, setCapPeriod] = useState<CapPeriod>(rule?.cap_period ?? 'month');
  const reviewRule = type === 'review' || type === 'photo_review';
  const [problem, setProblem] = useState<string | null>(null);
  const purchase = type === 'purchase';
  const effectiveMode: Mode = purchase ? mode : 'fixed';
  const effectiveScope = purchase && effectiveMode !== 'fixed' ? scope : 'order';

  const optionalInt = (value: string) => (value.trim() === '' ? null : Math.trunc(Number(value)));
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const body = system
      ? { name: name.trim(), description: description.trim() === '' ? null : description.trim() }
      : {
          name: name.trim(),
          description: description.trim() === '' ? null : description.trim(),
          award_mode: effectiveMode,
          points_fixed: effectiveMode === 'fixed' ? optionalInt(points) : null,
          multiplier: effectiveMode === 'multiplier' ? multiplier.trim() : null,
          points_per_unit_override: effectiveMode === 'per_currency_unit' ? rate.trim() : null,
          scope: effectiveMode === 'per_currency_unit' ? ('line' as const) : effectiveScope,
          stacking,
          conditions: {
            ...(minOrder.trim() === ''
              ? {}
              : { min_order_amount: { [currency]: minOrder.trim() } }),
            ...(effectiveScope === 'line' || effectiveMode === 'per_currency_unit'
              ? { products: { include: { product_ids: products.map((item) => item.id) } } }
              : {}),
            ...(reviewRule
              ? {
                  review: {
                    ...(minRating.trim() === '' ? {} : { min_rating: Number(minRating) }),
                    ...(minLength.trim() === '' ? {} : { min_body_length: Number(minLength) }),
                    ...(verified ? { require_verified_purchase: true } : {}),
                  },
                }
              : {}),
          },
          ...(reviewRule
            ? {
                cap_count_per_member: optionalInt(capCount),
                cap_period: capCount.trim() === '' ? null : capPeriod,
              }
            : {}),
          starts_at: startsAt === '' ? null : startsAt,
          ends_at: endsAt === '' ? null : endsAt,
          budget_points_total: optionalInt(budget),
          pending_override: immediate ? ('immediate' as const) : ('program_default' as const),
          expiry_months_override: optionalInt(expiry),
          show_in_storefront: storefront,
        };
    try {
      if (rule) {
        await callOperation(client, loyaltyEarnRuleUpdate, { id: rule.id, ...body });
      } else {
        await callOperation(client, loyaltyEarnRuleCreate, { rule_type: type, ...body } as never);
      }
      show({ message: t(m.rules.saved) });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  const formId = 'loyalty-rule-form';
  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={rule ? t(m.rules.editTitle) : t(m.rules.newTitle)}
      footer={
        <>
          <Button onClick={onClose}>{t(m.rules.cancel)}</Button>
          <Button type="submit" form={formId} variant="primary">
            {t(m.rules.save)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        data-testid="loyalty-rule-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.rules.field.name)}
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
          {t(m.rules.field.description)}
          <Input
            maxLength={500}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        {system ? null : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.type)}
                <Select
                  aria-label={t(m.rules.field.type)}
                  value={type}
                  disabled={rule !== null}
                  onValueChange={(value) => {
                    setType(value as RuleType);
                  }}
                  options={LOYALTY_EARN_RULE_TYPE_VALUES.map((value) => ({
                    value,
                    label: t(m.rules.type[value]),
                  }))}
                />
              </label>
              {purchase ? (
                <label className="flex flex-col gap-1 text-sm">
                  {t(m.rules.field.mode)}
                  <Select
                    aria-label={t(m.rules.field.mode)}
                    value={mode}
                    onValueChange={(value) => {
                      setMode(value as Mode);
                    }}
                    options={(['multiplier', 'fixed', 'per_currency_unit'] as const).map(
                      (value) => ({
                        value,
                        label: t(m.rules.mode[value]),
                      }),
                    )}
                  />
                </label>
              ) : null}
            </div>
            {effectiveMode === 'fixed' ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.points)}
                <Input
                  required
                  type="number"
                  min={1}
                  max={1_000_000}
                  value={points}
                  onChange={(event) => {
                    setPoints(event.target.value);
                  }}
                />
              </label>
            ) : null}
            {effectiveMode === 'multiplier' ? (
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  {t(m.rules.field.multiplier)}
                  <Input
                    required
                    inputMode="decimal"
                    value={multiplier}
                    onChange={(event) => {
                      setMultiplier(event.target.value);
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t(m.rules.field.scope)}
                  <Select
                    aria-label={t(m.rules.field.scope)}
                    value={scope}
                    onValueChange={(value) => {
                      setScope(value as typeof scope);
                    }}
                    options={(['order', 'line'] as const).map((value) => ({
                      value,
                      label: t(m.rules.scope[value]),
                    }))}
                  />
                </label>
              </div>
            ) : null}
            {effectiveMode === 'per_currency_unit' ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.rate)}
                <Input
                  required
                  inputMode="decimal"
                  value={rate}
                  onChange={(event) => {
                    setRate(event.target.value);
                  }}
                />
              </label>
            ) : null}
            {effectiveScope === 'line' || effectiveMode === 'per_currency_unit' ? (
              <EntityPicker
                label={t(m.rules.field.products)}
                multiple
                value={products}
                queryKey={['loyalty-rule-products']}
                search={async (search) => {
                  const page = await callOperation(client, productList, { first: 20, search });
                  return page.items.map((item) => ({ id: item.id, label: item.name }));
                }}
                onChange={setProducts}
              />
            ) : null}
            {purchase && effectiveMode === 'multiplier' && effectiveScope === 'order' ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.stacking)}
                <Select
                  aria-label={t(m.rules.field.stacking)}
                  value={stacking}
                  onValueChange={(value) => {
                    setStacking(value as typeof stacking);
                  }}
                  options={(['max', 'multiply'] as const).map((value) => ({
                    value,
                    label: t(m.rules.stacking[value]),
                  }))}
                />
              </label>
            ) : null}
            {reviewRule ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.minRating)}
                    <Input
                      type="number"
                      min={1}
                      max={5}
                      value={minRating}
                      onChange={(event) => {
                        setMinRating(event.target.value);
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.minLength)}
                    <Input
                      type="number"
                      min={0}
                      value={minLength}
                      onChange={(event) => {
                        setMinLength(event.target.value);
                      }}
                    />
                  </label>
                </div>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={verified}
                    onCheckedChange={(checked) => {
                      setVerified(checked);
                    }}
                  />
                  {t(m.rules.field.verified)}
                </label>
                <div className="grid grid-cols-2 gap-3">
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.capCount)}
                    <Input
                      type="number"
                      min={1}
                      value={capCount}
                      onChange={(event) => {
                        setCapCount(event.target.value);
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.capPeriod)}
                    <Select
                      aria-label={t(m.rules.field.capPeriod)}
                      value={capPeriod}
                      onValueChange={(value) => {
                        setCapPeriod(value as CapPeriod);
                      }}
                      options={CAP_PERIODS.map((value) => ({
                        value,
                        label: t(m.rules.period[value]),
                      }))}
                    />
                  </label>
                </div>
              </>
            ) : null}
            {purchase ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.minOrder, { currency })}
                <Input
                  inputMode="decimal"
                  value={minOrder}
                  onChange={(event) => {
                    setMinOrder(event.target.value);
                  }}
                />
              </label>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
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
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.budget)}
                <Input
                  type="number"
                  min={1}
                  value={budget}
                  onChange={(event) => {
                    setBudget(event.target.value);
                  }}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t(m.rules.field.expiry)}
                <Input
                  type="number"
                  min={1}
                  max={120}
                  value={expiry}
                  onChange={(event) => {
                    setExpiry(event.target.value);
                  }}
                />
              </label>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={immediate}
                onCheckedChange={(checked) => {
                  setImmediate(checked);
                }}
              />
              {t(m.rules.field.immediate)}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={storefront}
                onCheckedChange={(checked) => {
                  setStorefront(checked);
                }}
              />
              {t(m.rules.field.storefront)}
            </label>
          </>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-danger text-sm">
            {problem}
          </p>
        )}
      </form>
    </Sheet>
  );
}
