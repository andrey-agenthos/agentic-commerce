import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  cn,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Switch,
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import {
  returnPercent,
  WARNING_DAY_CHOICES,
  type ChannelDraft,
  type DraftProblem,
  type ProgramDraft,
} from '../lib/program-draft';

// F20 §12.1 field groups over a `ProgramDraft`, shared by the setup wizard and the Settings tab.

const m = loyaltyMessages;
type Props = {
  draft: ProgramDraft;
  set: (patch: Partial<ProgramDraft>) => void;
  disabled?: boolean;
};

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      {children}
    </label>
  );
}

/** A radio list whose options carry a one-line explanation. */
function ExplainedRadios<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: V;
  options: readonly { value: V; title: string; help?: string }[];
  onChange: (value: V) => void;
  disabled?: boolean;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm">{label}</legend>
      <RadioGroup
        aria-label={label}
        value={value}
        disabled={disabled ?? false}
        onValueChange={(next) => {
          const found = options.find((option) => option.value === next);
          if (found) onChange(found.value);
        }}
      >
        {options.map((option) => (
          <label key={option.value} className="flex items-start gap-2 text-sm">
            <RadioGroupItem value={option.value} className="mt-0.5" />
            <span>
              <span>{option.title}</span>
              {option.help === undefined ? null : (
                <span className="text-muted-fg block text-xs">{option.help}</span>
              )}
            </span>
          </label>
        ))}
      </RadioGroup>
    </fieldset>
  );
}

export function ProblemList({ problems }: { problems: readonly DraftProblem[] }) {
  const t = useT();
  if (problems.length === 0) return null;
  return (
    <div role="alert" className="text-bad-fg text-sm">
      <p>{t(m.wizard.fixFirst)}</p>
      <ul className="list-disc pl-5">
        {problems.map((problem) => (
          <li key={problem}>{t(m.wizard.problem[problem])}</li>
        ))}
      </ul>
    </div>
  );
}

/** §12.1 step 2: green up to 5 %, amber up to 10 %, red above ("High cost"). */
export function returnTone(percent: number): StatusTone {
  if (percent > 10) return 'bad';
  if (percent > 5) return 'warn';
  return 'ok';
}

export function ReturnBadge({ percent }: { percent: number | null }) {
  const t = useT();
  const format = useFormat();
  if (percent === null) return null;
  return (
    <StatusBadge tone={returnTone(percent)}>
      {percent > 10
        ? t(m.settings.highCost)
        : t(m.settings.returnPercent, {
            value: format.number(percent, { maximumFractionDigits: 2 }),
          })}
    </StatusBadge>
  );
}

/** §12.1 step 1: names with a live preview, enrollment, guest claim and terms. */
export function BasicsFields({ draft, set, disabled = false }: Props) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <Field label={t(m.setup.name)}>
        <Input
          disabled={disabled}
          value={draft.name}
          onChange={(event) => {
            set({ name: event.target.value });
          }}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t(m.setup.pointsName)}>
          <Input
            disabled={disabled}
            value={draft.points_name}
            onChange={(event) => {
              set({ points_name: event.target.value });
            }}
          />
        </Field>
        <Field label={t(m.setup.pointsNameSingular)}>
          <Input
            disabled={disabled}
            value={draft.points_name_singular}
            onChange={(event) => {
              set({ points_name_singular: event.target.value });
            }}
          />
        </Field>
      </div>
      <p className="text-muted-fg text-xs" data-testid="loyalty-points-preview">
        {t(m.setup.preview, { name: draft.points_name })}
      </p>
      <ExplainedRadios
        label={t(m.setup.enrollment)}
        value={draft.enrollment_mode}
        disabled={disabled}
        onChange={(enrollment_mode) => {
          set({ enrollment_mode });
        }}
        options={[
          {
            value: 'automatic',
            title: t(m.setup.enrollmentAutomatic),
            help: t(m.wizard.enrollmentHelp.automatic),
          },
          {
            value: 'opt_in',
            title: t(m.setup.enrollmentOptIn),
            help: t(m.wizard.enrollmentHelp.opt_in),
          },
        ]}
      />
      <label className="flex items-center gap-2 text-sm">
        <Switch
          disabled={disabled}
          checked={draft.allow_guest_earning_claim}
          onCheckedChange={(allow_guest_earning_claim) => {
            set({ allow_guest_earning_claim });
          }}
        />
        {t(m.fields.guestClaim)}
      </label>
      {draft.allow_guest_earning_claim ? (
        <div className="w-48">
          <Field label={t(m.fields.guestDays)}>
            <Input
              disabled={disabled}
              inputMode="numeric"
              value={draft.guest_claim_lookback_days}
              onChange={(event) => {
                set({ guest_claim_lookback_days: event.target.value });
              }}
            />
          </Field>
        </div>
      ) : null}
      <Field label={t(m.fields.termsUrl)}>
        <Input
          disabled={disabled}
          inputMode="url"
          value={draft.terms_url}
          onChange={(event) => {
            set({ terms_url: event.target.value });
          }}
        />
      </Field>
    </div>
  );
}

/** §12.1 step 2: earn basis, rounding, trigger and caps (the channel table is separate). */
export function EarningFields({ draft, set, disabled = false }: Props) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm">{t(m.fields.basis)}</legend>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            disabled={disabled}
            checked={draft.earn_basis_tax_mode === 'gross'}
            onCheckedChange={(checked) => {
              set({ earn_basis_tax_mode: checked ? 'gross' : 'net' });
            }}
          />
          {t(m.fields.includeTax)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            disabled={disabled}
            checked={draft.earn_include_shipping}
            onCheckedChange={(earn_include_shipping) => {
              set({ earn_include_shipping });
            }}
          />
          {t(m.fields.includeShipping)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            disabled={disabled}
            checked={draft.earn_exclude_gift_card_tender}
            onCheckedChange={(earn_exclude_gift_card_tender) => {
              set({ earn_exclude_gift_card_tender });
            }}
          />
          {t(m.fields.excludeGiftCards)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            disabled={disabled}
            checked={draft.earn_exclude_store_credit_tender}
            onCheckedChange={(earn_exclude_store_credit_tender) => {
              set({ earn_exclude_store_credit_tender });
            }}
          />
          {t(m.fields.excludeStoreCredit)}
        </label>
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t(m.fields.rounding)}>
          <Select
            aria-label={t(m.fields.rounding)}
            disabled={disabled}
            value={draft.rounding_mode}
            onValueChange={(value) => {
              set({ rounding_mode: value as ProgramDraft['rounding_mode'] });
            }}
            options={(['floor', 'round_half_up', 'ceil'] as const).map((value) => ({
              value,
              label: t(m.fields.roundingMode[value]),
            }))}
          />
        </Field>
        <Field label={t(m.fields.trigger)}>
          <Select
            aria-label={t(m.fields.trigger)}
            disabled={disabled}
            value={draft.earn_trigger}
            onValueChange={(value) => {
              set({ earn_trigger: value as ProgramDraft['earn_trigger'] });
            }}
            options={(['order_paid', 'order_fulfilled'] as const).map((value) => ({
              value,
              label: t(m.fields.triggerMode[value]),
            }))}
          />
        </Field>
        <Field label={t(m.fields.maxPerOrder)}>
          <Input
            disabled={disabled}
            inputMode="numeric"
            value={draft.max_points_per_order}
            onChange={(event) => {
              set({ max_points_per_order: event.target.value });
            }}
          />
        </Field>
        <Field label={t(m.fields.maxBalance)}>
          <Input
            disabled={disabled}
            inputMode="numeric"
            value={draft.max_balance}
            onChange={(event) => {
              set({ max_balance: event.target.value });
            }}
          />
        </Field>
      </div>
    </div>
  );
}

/** §12.1 step 2 per-channel table: on, earn rate, point value, return %, redemption limits. */
export function ChannelEconomicsTable({
  rows,
  setRow,
  disabled = false,
}: {
  rows: readonly ChannelDraft[];
  setRow: (channelId: string, patch: Partial<ChannelDraft>) => void;
  disabled?: boolean;
}) {
  const t = useT();
  if (rows.length === 0) return <p className="text-muted-fg text-sm">{t(m.wizard.noChannels)}</p>;
  const cell = (
    row: ChannelDraft,
    key: 'earn' | 'value' | 'min_redeem' | 'step' | 'max_percent',
    label: string,
  ) => (
    <td className="py-1.5 pr-2">
      <Input
        aria-label={t(m.fields.cellLabel, { field: label, channel: row.name })}
        disabled={disabled || !row.enabled}
        inputMode="decimal"
        value={row[key]}
        onChange={(event) => {
          setRow(row.channel_id, { [key]: event.target.value });
        }}
      />
    </td>
  );
  return (
    <table className="w-full text-sm" data-testid="loyalty-channel-economics">
      <thead>
        <tr className="text-muted-fg text-left">
          <th className="py-1 font-normal">{t(m.fields.channel)}</th>
          <th className="py-1 font-normal">{t(m.fields.enabled)}</th>
          <th className="py-1 font-normal">{t(m.fields.earnRate)}</th>
          <th className="py-1 font-normal">{t(m.fields.pointValue)}</th>
          <th className="py-1 font-normal">{t(m.fields.returnRate)}</th>
          <th className="py-1 font-normal">{t(m.fields.minRedeem)}</th>
          <th className="py-1 font-normal">{t(m.fields.step)}</th>
          <th className="py-1 font-normal">{t(m.fields.maxPercent)}</th>
          <th className="py-1 font-normal">{t(m.fields.redemption)}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.channel_id} className="border-border border-t">
            <td className="py-1.5 pr-2">
              {row.name} <span className="text-muted-fg num text-xs">{row.currency}</span>
            </td>
            <td className="py-1.5 pr-2">
              <Switch
                aria-label={t(m.fields.cellLabel, {
                  field: t(m.fields.enabled),
                  channel: row.name,
                })}
                disabled={disabled}
                checked={row.enabled}
                onCheckedChange={(enabled) => {
                  setRow(row.channel_id, { enabled });
                }}
              />
            </td>
            {cell(row, 'earn', t(m.fields.earnRate))}
            {cell(row, 'value', t(m.fields.pointValue))}
            <td className="py-1.5 pr-2">
              {row.enabled ? <ReturnBadge percent={returnPercent(row.earn, row.value)} /> : null}
            </td>
            {cell(row, 'min_redeem', t(m.fields.minRedeem))}
            {cell(row, 'step', t(m.fields.step))}
            {cell(row, 'max_percent', t(m.fields.maxPercent))}
            <td className="py-1.5">
              <Switch
                aria-label={t(m.fields.cellLabel, {
                  field: t(m.fields.redemption),
                  channel: row.name,
                })}
                disabled={disabled || !row.enabled}
                checked={row.redemption}
                onCheckedChange={(redemption) => {
                  setRow(row.channel_id, { redemption });
                }}
              />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** §12.1 step 3: when earned points become available and when they expire. */
export function AvailabilityFields({ draft, set, disabled = false }: Props) {
  const t = useT();
  const toggleWarning = (days: number) => {
    const has = draft.expiry_warning_days.includes(days);
    set({
      expiry_warning_days: has
        ? draft.expiry_warning_days.filter((value) => value !== days)
        : [...draft.expiry_warning_days, days].slice(-5),
    });
  };
  return (
    <div className="flex flex-col gap-4">
      <ExplainedRadios
        label={t(m.fields.pending)}
        value={draft.pending_mode}
        disabled={disabled}
        onChange={(pending_mode) => {
          set({ pending_mode });
        }}
        options={(['immediate', 'fixed_days', 'return_window'] as const).map((value) => ({
          value,
          title: t(m.fields.pendingMode[value]),
          help: t(m.fields.pendingHelp[value]),
        }))}
      />
      {draft.pending_mode === 'immediate' ? null : (
        <div className="w-48">
          <Field label={t(m.fields.pendingDays)}>
            <Input
              disabled={disabled}
              inputMode="numeric"
              value={draft.pending_days}
              onChange={(event) => {
                set({ pending_days: event.target.value });
              }}
            />
          </Field>
        </div>
      )}
      <ExplainedRadios
        label={t(m.fields.expiry)}
        value={draft.expiry_policy}
        disabled={disabled}
        onChange={(expiry_policy) => {
          set({ expiry_policy });
        }}
        options={(['none', 'fixed_lot', 'inactivity'] as const).map((value) => ({
          value,
          title: t(m.fields.expiryMode[value]),
        }))}
      />
      {draft.expiry_policy === 'none' ? null : (
        <>
          <div className="w-48">
            <Field label={t(m.fields.expiryMonths)}>
              <Input
                disabled={disabled}
                inputMode="numeric"
                value={
                  draft.expiry_policy === 'fixed_lot'
                    ? draft.expiry_months
                    : draft.inactivity_months
                }
                onChange={(event) => {
                  set(
                    draft.expiry_policy === 'fixed_lot'
                      ? { expiry_months: event.target.value }
                      : { inactivity_months: event.target.value },
                  );
                }}
              />
            </Field>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm">{t(m.fields.warnings)}</span>
            <div className="flex flex-wrap gap-2">
              {WARNING_DAY_CHOICES.map((days) => {
                const on = draft.expiry_warning_days.includes(days);
                return (
                  <Button
                    key={days}
                    size="sm"
                    disabled={disabled}
                    aria-pressed={on}
                    className={cn(on && 'glow-selected border-accent')}
                    onClick={() => {
                      toggleWarning(days);
                    }}
                  >
                    {t(m.fields.warningDays, { days })}
                  </Button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** Settings: debt, restores on cancel/refund and the liability value (§5.1). */
export function BalanceFields({ draft, set, disabled = false }: Props) {
  const t = useT();
  return (
    <div className="flex flex-col gap-3">
      <Field label={t(m.fields.negativeBalance)}>
        <Select
          aria-label={t(m.fields.negativeBalance)}
          disabled={disabled}
          value={draft.negative_balance_policy}
          onValueChange={(value) => {
            set({ negative_balance_policy: value as ProgramDraft['negative_balance_policy'] });
          }}
          options={(['allow_debt', 'clamp_to_zero'] as const).map((value) => ({
            value,
            label: t(m.fields.negativeMode[value]),
          }))}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          disabled={disabled}
          checked={draft.restore_points_on_order_cancel}
          onCheckedChange={(restore_points_on_order_cancel) => {
            set({ restore_points_on_order_cancel });
          }}
        />
        {t(m.fields.restoreOnCancel)}
      </label>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          disabled={disabled}
          checked={draft.restore_points_on_refund}
          onCheckedChange={(restore_points_on_refund) => {
            set({ restore_points_on_refund });
          }}
        />
        {t(m.fields.restoreOnRefund)}
      </label>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t(m.fields.liabilityValue, { currency: draft.liability_currency })}>
          <Input
            disabled={disabled}
            inputMode="decimal"
            value={draft.liability_point_value_amount}
            onChange={(event) => {
              set({ liability_point_value_amount: event.target.value });
            }}
          />
        </Field>
        <Field label={t(m.fields.breakage)}>
          <Input
            disabled={disabled}
            inputMode="decimal"
            value={draft.expected_breakage_percent}
            onChange={(event) => {
              set({ expected_breakage_percent: event.target.value });
            }}
          />
        </Field>
      </div>
    </div>
  );
}

/** §12.1 step 4 / §12.6 program-level tier settings. */
export function TierSettingsFields({ draft, set, disabled = false }: Props) {
  const t = useT();
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t(m.fields.tierMetric)}>
        <Select
          aria-label={t(m.fields.tierMetric)}
          disabled={disabled}
          value={draft.tier_metric}
          onValueChange={(value) => {
            set({ tier_metric: value as ProgramDraft['tier_metric'] });
          }}
          options={(['points', 'spend', 'orders'] as const).map((value) => ({
            value,
            label: t(m.fields.tierMetricMode[value]),
          }))}
        />
      </Field>
      <Field label={t(m.fields.tierPeriod)}>
        <Select
          aria-label={t(m.fields.tierPeriod)}
          disabled={disabled}
          value={draft.tier_period}
          onValueChange={(value) => {
            set({ tier_period: value as ProgramDraft['tier_period'] });
          }}
          options={(['rolling_12_months', 'calendar_year', 'lifetime'] as const).map((value) => ({
            value,
            label: t(m.fields.tierPeriodMode[value]),
          }))}
        />
      </Field>
      <Field label={t(m.fields.retention)}>
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={draft.tier_retention_months}
          onChange={(event) => {
            set({ tier_retention_months: event.target.value });
          }}
        />
      </Field>
      <Field label={t(m.fields.grace)}>
        <Input
          disabled={disabled}
          inputMode="numeric"
          value={draft.tier_grace_days}
          onChange={(event) => {
            set({ tier_grace_days: event.target.value });
          }}
        />
      </Field>
      <Field label={t(m.fields.downgrade)}>
        <Select
          aria-label={t(m.fields.downgrade)}
          disabled={disabled}
          value={draft.tier_downgrade_mode}
          onValueChange={(value) => {
            set({ tier_downgrade_mode: value as ProgramDraft['tier_downgrade_mode'] });
          }}
          options={(['one_level', 'to_qualified', 'never'] as const).map((value) => ({
            value,
            label: t(m.fields.downgradeMode[value]),
          }))}
        />
      </Field>
    </div>
  );
}
