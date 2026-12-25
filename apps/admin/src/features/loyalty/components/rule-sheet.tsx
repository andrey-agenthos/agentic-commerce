import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_EARN_RULE_TYPE_VALUES,
  loyaltyEarnRuleCreate,
  loyaltyEarnRuleUpdate,
  type LoyaltyEarnRule,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import { DateTimeInput } from '../../../shared/inputs';
import { Button, Checkbox, Input, Select, Sheet, useToast } from '../../../shared/ui';
import { loyaltyTiersQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import {
  draftFromRule,
  effective,
  isOrderRule,
  isRepeatable,
  isReviewRule,
  ruleBody,
  type CapPeriod,
  type RuleDraft,
  type RuleMode,
  type RuleType,
} from '../lib/rule-draft';
import { RulePreview } from './rule-preview';
import { RuleSelector } from './rule-selector';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;
const CAP_PERIODS: CapPeriod[] = ['day', 'week', 'month', 'year', 'lifetime'];
const NETWORKS = ['instagram', 'facebook', 'tiktok', 'youtube', 'x', 'other'] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="border-border flex flex-col gap-3 border-t pt-3">
      <legend className="sr-only">{title}</legend>
      <h3 aria-hidden="true" className="text-sm font-semibold">
        {title}
      </h3>
      {children}
    </fieldset>
  );
}

function Field({
  label,
  value,
  onChange,
  ...input
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: 'number' | 'url';
  min?: number;
  max?: number;
  maxLength?: number;
  required?: boolean;
  inputMode?: 'decimal';
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <Input
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        {...input}
      />
    </label>
  );
}

function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: string; name: string }[];
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1 text-sm">
      <legend className="mb-1">{label}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {options.map((option) => (
          <label key={option.id} className="flex items-center gap-2">
            <Checkbox
              checked={value.includes(option.id)}
              onCheckedChange={(checked) => {
                onChange(
                  checked ? [...value, option.id] : value.filter((entry) => entry !== option.id),
                );
              }}
            />
            {option.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The rule editor (F20 §12.5 side sheet): award, conditions, schedule, limits, storefront, preview. */
export function RuleSheet({
  environmentId,
  program,
  canSeeOrders,
  channels,
  timeZone,
  rule,
  onClose,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canSeeOrders: boolean;
  channels: readonly { id: string; name: string }[];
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
  const currency = program.liability_currency;
  const system = rule?.is_system ?? false;
  const tiers = useQuery(loyaltyTiersQuery(api, environmentId));
  const [draft, setDraft] = useState<RuleDraft>(() => draftFromRule(rule, currency));
  const [problem, setProblem] = useState<string | null>(null);
  const set = (change: Partial<RuleDraft>) => {
    setDraft((current) => ({ ...current, ...change }));
  };
  const { mode, scope } = effective(draft);
  const purchase = draft.type === 'purchase';
  const orderRule = isOrderRule(draft.type);
  const programChannels = channels.filter((channel) =>
    program.channels.some((row) => row.channel_id === channel.id),
  );
  // Custom events come with the F19 event schemas; a saved rule keeps its type.
  const types = LOYALTY_EARN_RULE_TYPE_VALUES.filter(
    (type) => type !== 'custom_event' || rule?.rule_type === type,
  );

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const full = ruleBody(draft, rule, currency);
    try {
      if (rule) {
        const body = system ? { name: full.name, description: full.description } : full;
        await callOperation(client, loyaltyEarnRuleUpdate, { id: rule.id, ...body });
      } else {
        await callOperation(client, loyaltyEarnRuleCreate, { rule_type: draft.type, ...full });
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
        <Field
          label={t(m.rules.field.name)}
          required
          maxLength={120}
          value={draft.name}
          onChange={(name) => {
            set({ name });
          }}
        />
        <Field
          label={t(m.rules.field.description)}
          maxLength={500}
          value={draft.description}
          onChange={(description) => {
            set({ description });
          }}
        />
        {system ? null : (
          <>
            <Section title={t(m.rules.section.award)}>
              <div className="grid grid-cols-2 gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  {t(m.rules.field.type)}
                  <Select
                    aria-label={t(m.rules.field.type)}
                    value={draft.type}
                    disabled={rule !== null}
                    onValueChange={(value) => {
                      const type = value as RuleType;
                      // BR-F20-14: rules outside an order give their points at once by default.
                      set({ type, immediate: !isOrderRule(type) });
                    }}
                    options={types.map((value) => ({ value, label: t(m.rules.type[value]) }))}
                  />
                </label>
                {purchase ? (
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.mode)}
                    <Select
                      aria-label={t(m.rules.field.mode)}
                      value={draft.mode}
                      onValueChange={(value) => {
                        set({ mode: value as RuleMode });
                      }}
                      options={(['multiplier', 'fixed', 'per_currency_unit'] as const).map(
                        (value) => ({ value, label: t(m.rules.mode[value]) }),
                      )}
                    />
                  </label>
                ) : null}
              </div>
              {mode === 'fixed' ? (
                <Field
                  label={t(m.rules.field.points)}
                  required
                  type="number"
                  min={1}
                  max={1_000_000}
                  value={draft.points}
                  onChange={(points) => {
                    set({ points });
                  }}
                />
              ) : null}
              {mode === 'multiplier' ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field
                    label={t(m.rules.field.multiplier)}
                    required
                    inputMode="decimal"
                    value={draft.multiplier}
                    onChange={(multiplier) => {
                      set({ multiplier });
                    }}
                  />
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.scope)}
                    <Select
                      aria-label={t(m.rules.field.scope)}
                      value={draft.scope}
                      onValueChange={(value) => {
                        set({ scope: value as RuleDraft['scope'] });
                      }}
                      options={(['order', 'line'] as const).map((value) => ({
                        value,
                        label: t(m.rules.scope[value]),
                      }))}
                    />
                  </label>
                </div>
              ) : null}
              {mode === 'per_currency_unit' ? (
                <Field
                  label={t(m.rules.field.rate)}
                  required
                  inputMode="decimal"
                  value={draft.rate}
                  onChange={(rate) => {
                    set({ rate });
                  }}
                />
              ) : null}
              {mode === 'multiplier' && scope === 'order' ? (
                <label className="flex flex-col gap-1 text-sm">
                  {t(m.rules.field.stacking)}
                  <Select
                    aria-label={t(m.rules.field.stacking)}
                    value={draft.stacking}
                    onValueChange={(value) => {
                      set({ stacking: value as RuleDraft['stacking'] });
                    }}
                    options={(['max', 'multiply'] as const).map((value) => ({
                      value,
                      label: t(m.rules.stacking[value]),
                    }))}
                  />
                </label>
              ) : null}
            </Section>

            {orderRule || isReviewRule(draft.type) || draft.type === 'birthday' ? (
              <Section title={t(m.rules.section.conditions)}>
                {scope === 'line' ? (
                  <>
                    <p className="text-muted-fg text-xs">{t(m.rules.selector.hint)}</p>
                    <RuleSelector
                      client={client}
                      side="include"
                      value={draft.include}
                      onChange={(include) => {
                        set({ include });
                      }}
                    />
                    <details open={Object.values(draft.exclude).some((ids) => ids.length > 0)}>
                      <summary className="mb-2 cursor-pointer text-sm">
                        {t(m.rules.selector.exceptions)}
                      </summary>
                      <RuleSelector
                        client={client}
                        side="exclude"
                        value={draft.exclude}
                        onChange={(exclude) => {
                          set({ exclude });
                        }}
                      />
                    </details>
                  </>
                ) : null}
                {orderRule && programChannels.length > 1 ? (
                  <Choices
                    label={t(m.rules.field.channels)}
                    options={programChannels}
                    value={draft.channels}
                    onChange={(value) => {
                      set({ channels: value });
                    }}
                  />
                ) : null}
                {orderRule && (tiers.data?.length ?? 0) > 0 ? (
                  <Choices
                    label={t(m.rules.field.tiers)}
                    options={tiers.data ?? []}
                    value={draft.tiers}
                    onChange={(value) => {
                      set({ tiers: value });
                    }}
                  />
                ) : null}
                {orderRule ? (
                  <Field
                    label={t(m.rules.field.minOrder, { currency })}
                    inputMode="decimal"
                    value={draft.minOrder}
                    onChange={(minOrder) => {
                      set({ minOrder });
                    }}
                  />
                ) : null}
                {purchase ? (
                  <div className="grid grid-cols-2 gap-3">
                    <label className="flex flex-col gap-1 text-sm">
                      {t(m.rules.field.orderNumber)}
                      <Select
                        aria-label={t(m.rules.field.orderNumber)}
                        value={draft.orderOp}
                        onValueChange={(value) => {
                          set({ orderOp: value as RuleDraft['orderOp'] });
                        }}
                        options={(['eq', 'gte', 'lte'] as const).map((value) => ({
                          value,
                          label: t(m.rules.orderOp[value]),
                        }))}
                      />
                    </label>
                    <Field
                      label={t(m.rules.field.orderNumberValue)}
                      type="number"
                      min={1}
                      value={draft.orderNumber}
                      onChange={(orderNumber) => {
                        set({ orderNumber });
                      }}
                    />
                  </div>
                ) : null}
                {isReviewRule(draft.type) ? (
                  <>
                    <div className="grid grid-cols-2 gap-3">
                      <Field
                        label={t(m.rules.field.minRating)}
                        type="number"
                        min={1}
                        max={5}
                        value={draft.minRating}
                        onChange={(minRating) => {
                          set({ minRating });
                        }}
                      />
                      <Field
                        label={t(m.rules.field.minLength)}
                        type="number"
                        min={0}
                        value={draft.minLength}
                        onChange={(minLength) => {
                          set({ minLength });
                        }}
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={draft.verified}
                        onCheckedChange={(verified) => {
                          set({ verified });
                        }}
                      />
                      {t(m.rules.field.verified)}
                    </label>
                  </>
                ) : null}
                {draft.type === 'birthday' ? (
                  <div className="grid grid-cols-3 items-end gap-3">
                    <Field
                      label={t(m.rules.field.daysBefore)}
                      type="number"
                      min={0}
                      max={31}
                      value={draft.daysBefore}
                      onChange={(daysBefore) => {
                        set({ daysBefore });
                      }}
                    />
                    <Field
                      label={t(m.rules.field.minMembership)}
                      type="number"
                      min={0}
                      value={draft.minMembership}
                      onChange={(minMembership) => {
                        set({ minMembership });
                      }}
                    />
                    <Field
                      label={t(m.rules.field.birthDateStable)}
                      type="number"
                      min={0}
                      value={draft.birthDateStable}
                      onChange={(birthDateStable) => {
                        set({ birthDateStable });
                      }}
                    />
                  </div>
                ) : null}
              </Section>
            ) : null}

            <Section title={t(m.rules.section.schedule)}>
              <div className="grid grid-cols-2 gap-3">
                <DateTimeInput
                  mode="datetime"
                  label={t(m.rules.field.startsAt)}
                  timeZone={timeZone}
                  value={draft.startsAt}
                  onChange={(startsAt) => {
                    set({ startsAt });
                  }}
                />
                <DateTimeInput
                  mode="datetime"
                  label={t(m.rules.field.endsAt)}
                  timeZone={timeZone}
                  value={draft.endsAt}
                  onChange={(endsAt) => {
                    set({ endsAt });
                  }}
                />
              </div>
            </Section>

            <Section title={t(m.rules.section.limits)}>
              {isRepeatable(draft.type) ? (
                <div className="grid grid-cols-3 gap-3">
                  <Field
                    label={t(m.rules.field.capCount)}
                    type="number"
                    min={1}
                    value={draft.capCount}
                    onChange={(capCount) => {
                      set({ capCount });
                    }}
                  />
                  <Field
                    label={t(m.rules.field.capPoints)}
                    type="number"
                    min={1}
                    value={draft.capPoints}
                    onChange={(capPoints) => {
                      set({ capPoints });
                    }}
                  />
                  <label className="flex flex-col gap-1 text-sm">
                    {t(m.rules.field.capPeriod)}
                    <Select
                      aria-label={t(m.rules.field.capPeriod)}
                      value={draft.capPeriod}
                      onValueChange={(value) => {
                        set({ capPeriod: value as CapPeriod });
                      }}
                      options={CAP_PERIODS.map((value) => ({
                        value,
                        label: t(m.rules.period[value]),
                      }))}
                    />
                  </label>
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label={t(m.rules.field.budget)}
                  type="number"
                  min={1}
                  value={draft.budget}
                  onChange={(budget) => {
                    set({ budget });
                  }}
                />
                <Field
                  label={t(m.rules.field.priority)}
                  type="number"
                  min={0}
                  max={10_000}
                  value={draft.priority}
                  onChange={(priority) => {
                    set({ priority });
                  }}
                />
              </div>
            </Section>

            <Section title={t(m.rules.section.availability)}>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.immediate}
                  onCheckedChange={(immediate) => {
                    set({ immediate });
                  }}
                />
                {t(m.rules.field.immediate)}
              </label>
              <Field
                label={t(m.rules.field.expiry)}
                type="number"
                min={1}
                max={120}
                value={draft.expiry}
                onChange={(expiry) => {
                  set({ expiry });
                }}
              />
            </Section>

            <Section title={t(m.rules.section.storefront)}>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={draft.storefront}
                  onCheckedChange={(storefront) => {
                    set({ storefront });
                  }}
                />
                {t(m.rules.field.storefront)}
              </label>
              {draft.type === 'social_follow' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="flex flex-col gap-1 text-sm">
                      {t(m.rules.field.network)}
                      <Select
                        aria-label={t(m.rules.field.network)}
                        value={draft.network}
                        onValueChange={(network) => {
                          set({ network });
                        }}
                        options={NETWORKS.map((value) => ({
                          value,
                          label: t(m.rules.network[value]),
                        }))}
                      />
                    </label>
                    <Field
                      label={t(m.rules.field.cta)}
                      maxLength={60}
                      value={draft.cta}
                      onChange={(cta) => {
                        set({ cta });
                      }}
                    />
                  </div>
                  <Field
                    label={t(m.rules.field.url)}
                    type="url"
                    required
                    value={draft.url}
                    onChange={(url) => {
                      set({ url });
                    }}
                  />
                </>
              ) : null}
            </Section>
            {orderRule && canSeeOrders ? (
              <RulePreview client={client} draft={draft} rule={rule} currency={currency} />
            ) : null}
          </>
        )}
        {rule ? <TranslationsLink entityType="loyalty_earn_rule" entityId={rule.id} /> : null}
        {problem === null ? null : (
          <p role="alert" className="text-danger text-sm">
            {problem}
          </p>
        )}
      </form>
    </Sheet>
  );
}
