import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  copurchaseRun,
  merchandisingSettingsUpdate,
  ORIGIN_WEIGHT_KEYS,
  RELATION_REASON_CODE_VALUES,
  type EffectiveMerchandisingSettings,
  type MerchandisingSettings,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  SettingsField,
  SettingsForm,
  SettingsNumber,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  inRange,
  settingsLayoutMessages as layout,
} from '../../../shared/settings';
import { Button, Input, PageHeader, Select, UnitInput, useToast } from '../../../shared/ui';
import { merchandisingSettingsQuery } from '../api/settings-queries';
import { ruleMessages } from '../lib/rule-messages';
import { settingsMessages as m } from '../lib/settings-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Settings = EffectiveMerchandisingSettings;
type NumberSection = 'copurchase' | 'coview' | 'feedback' | 'cart_nudges';
type FieldKey = keyof typeof m.fields;

/** One setting of a section: a whole number, a decimal, a switch or a choice. */
type Field =
  | {
      kind: 'int';
      key: string;
      label: FieldKey;
      min: number;
      max: number;
      unit?: MessageDescriptor;
    }
  | {
      kind: 'decimal';
      key: string;
      label: FieldKey;
      min: number;
      max: number;
      unit?: MessageDescriptor;
    }
  | { kind: 'switch'; key: string; label: FieldKey }
  | { kind: 'select'; key: string; label: FieldKey; options: readonly (keyof typeof m.options)[] };

const help = m.help as Partial<Record<string, MessageDescriptor>>;

/** §12.8 sections of the settings the engine reads today, with the contract's ranges. */
const NUMBER_SECTIONS: {
  section: NumberSection;
  title: MessageDescriptor;
  description: MessageDescriptor;
  rows: Field[][];
}[] = [
  {
    section: 'copurchase',
    title: m.sections.copurchase,
    description: m.sectionHelp.copurchase,
    rows: [
      [
        {
          kind: 'int',
          key: 'window_days',
          label: 'window_days',
          min: 1,
          max: 3650,
          unit: layout.days,
        },
        {
          kind: 'int',
          key: 'recent_window_days',
          label: 'recent_window_days',
          min: 1,
          max: 3650,
          unit: layout.days,
        },
      ],
      [
        {
          kind: 'int',
          key: 'half_life_days',
          label: 'half_life_days',
          min: 0,
          max: 3650,
          unit: layout.days,
        },
        { kind: 'int', key: 'min_pair_orders', label: 'min_pair_orders', min: 1, max: 1000 },
      ],
      [
        { kind: 'decimal', key: 'min_confidence', label: 'min_confidence', min: 0, max: 1 },
        { kind: 'decimal', key: 'min_lift', label: 'min_lift', min: 0, max: 100 },
      ],
      [
        { kind: 'int', key: 'max_basket_size', label: 'max_basket_size', min: 2, max: 500 },
        {
          kind: 'int',
          key: 'merge_customer_orders_hours',
          label: 'merge_customer_orders_hours',
          min: 0,
          max: 720,
          unit: layout.hours,
        },
      ],
      [
        { kind: 'int', key: 'top_k', label: 'top_k', min: 1, max: 200 },
        {
          kind: 'select',
          key: 'auto_status',
          label: 'auto_status',
          options: ['active', 'suggested'],
        },
      ],
      [
        {
          kind: 'select',
          key: 'schedule',
          label: 'schedule',
          options: ['daily', 'weekly', 'manual'],
        },
      ],
    ],
  },
  {
    section: 'coview',
    title: m.sections.coview,
    description: m.sectionHelp.coview,
    rows: [
      [{ kind: 'switch', key: 'enabled', label: 'coview_enabled' }],
      [
        {
          kind: 'int',
          key: 'window_days',
          label: 'window_days',
          min: 1,
          max: 3650,
          unit: layout.days,
        },
        {
          kind: 'int',
          key: 'session_gap_minutes',
          label: 'session_gap_minutes',
          min: 1,
          max: 1440,
          unit: layout.minutes,
        },
      ],
      [
        {
          kind: 'int',
          key: 'max_views_per_session',
          label: 'max_views_per_session',
          min: 2,
          max: 1000,
        },
        { kind: 'int', key: 'min_pair_sessions', label: 'min_pair_sessions', min: 1, max: 1000 },
      ],
      [
        {
          kind: 'select',
          key: 'auto_status',
          label: 'auto_status',
          options: ['active', 'suggested'],
        },
      ],
    ],
  },
  {
    section: 'feedback',
    title: m.sections.feedback,
    description: m.sectionHelp.feedback,
    rows: [
      [{ kind: 'switch', key: 'adaptive_thresholds', label: 'adaptive_thresholds' }],
      [{ kind: 'int', key: 'min_decisions', label: 'min_decisions', min: 5, max: 200 }],
    ],
  },
  {
    section: 'cart_nudges',
    title: m.sections.nudges,
    description: m.sectionHelp.nudges,
    rows: [
      [{ kind: 'switch', key: 'enabled', label: 'nudges_enabled' }],
      [
        {
          kind: 'decimal',
          key: 'filler_price_slack',
          label: 'filler_price_slack',
          min: 1,
          max: 10,
          unit: m.times,
        },
        { kind: 'int', key: 'max_fillers', label: 'max_fillers', min: 1, max: 24 },
      ],
    ],
  },
];

type Text = Record<string, string | boolean>;
type Values = {
  origin_weights: Record<string, string>;
  copurchase: Text;
  coview: Text;
  feedback: Text;
  cart_nudges: Text;
  default_cache_ttl_seconds: string;
  /** reason code → locale → label ('' = none). */
  reason_labels: Record<string, Record<string, string>>;
};

const asText = (section: Record<string, unknown>): Text =>
  Object.fromEntries(
    Object.entries(section).map(([key, value]) => [
      key,
      typeof value === 'boolean' ? value : String(value),
    ]),
  );

function toValues(settings: Settings, locales: readonly string[]): Values {
  return {
    origin_weights: asText(settings.origin_weights) as Record<string, string>,
    copurchase: asText(settings.copurchase),
    coview: asText(settings.coview),
    feedback: asText(settings.feedback),
    cart_nudges: asText(settings.cart_nudges),
    default_cache_ttl_seconds: String(settings.default_cache_ttl_seconds),
    reason_labels: Object.fromEntries(
      RELATION_REASON_CODE_VALUES.map((code) => [
        code,
        Object.fromEntries(
          locales.map((locale) => [locale, settings.reason_labels[code]?.[locale] ?? '']),
        ),
      ]),
    ),
  };
}

const decimalIn = (text: string, min: number, max: number) => {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) && value >= min && value <= max;
};

/** Typed text back to the section's numbers, booleans and choices. */
function fromText(text: Text, defaults: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(defaults).map(([key, fallback]): [string, unknown] => {
      const value = text[key];
      return [key, typeof fallback === 'number' ? Number(value) : value];
    }),
  );
}

/** Only changed sections go to `merchandising_settings.update`, each one whole. */
export function settingsPatch(values: Values, settings: Settings): Record<string, unknown> {
  const labels: Record<string, Record<string, string>> = {};
  for (const [code, byLocale] of Object.entries(values.reason_labels)) {
    // A locale the form does not show keeps its stored label.
    const stored = (settings.reason_labels as Record<string, Record<string, string>>)[code] ?? {};
    const kept = Object.fromEntries(
      Object.entries({ ...stored, ...byLocale })
        .map(([locale, text]) => [locale, text.trim()] as const)
        .filter(([, text]) => text !== ''),
    );
    if (Object.keys(kept).length > 0) labels[code] = kept;
  }
  const next: Record<string, unknown> = {
    origin_weights: fromText(values.origin_weights, settings.origin_weights),
    copurchase: fromText(values.copurchase, settings.copurchase),
    coview: fromText(values.coview, settings.coview),
    feedback: fromText(values.feedback, settings.feedback),
    cart_nudges: fromText(values.cart_nudges, settings.cart_nudges),
    default_cache_ttl_seconds: Number(values.default_cache_ttl_seconds),
    reason_labels: labels,
  };
  const patch: Record<string, unknown> = {};
  for (const [section, value] of Object.entries(next)) {
    if (JSON.stringify(value) !== JSON.stringify(settings[section as keyof Settings])) {
      patch[section] = value;
    }
  }
  return patch;
}

/** `/merchandising/settings` (F11 §12.8, F11.18). */
export function MerchandisingSettingsPage() {
  const t = useT();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const api = { ...router.options.context.api, environmentId };
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(merchandisingSettingsQuery(api));
  const { data: dashboard } = useSuspenseQuery(
    dashboardContextQuery(router.options.context.api, environmentId),
  );
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const locales = dashboard.content_locales;
  const { show } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const { control, handleSubmit, formState, reset } = useForm<Values>({
    defaultValues: toValues(data.settings, locales),
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    const patch = settingsPatch(values, data.settings);
    if (Object.keys(patch).length === 0) {
      reset(values);
      return;
    }
    try {
      const saved: MerchandisingSettings = await callOperation(api, merchandisingSettingsUpdate, {
        ...patch,
        ...(data.version > 0 ? { expected_version: data.version } : {}),
      });
      queryClient.setQueryData(merchandisingSettingsQuery(api).queryKey, saved);
      reset(toValues(saved.settings, locales));
      show({ message: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.code === 'CONFLICT' ? t(m.conflict) : (first?.message ?? t(m.failed)));
    }
  });

  const recompute = async () => {
    try {
      await callOperation(api, copurchaseRun, {});
      show({ message: t(m.recomputeQueued) });
    } catch {
      setProblem(t(m.recomputeFailed));
    }
  };

  return (
    <>
      <PageHeader title={t(m.title)} />
      <SettingsForm
        dirty={formState.isDirty}
        saving={formState.isSubmitting}
        writable={canWrite}
        error={problem}
        errorCount={Object.keys(formState.errors).length}
        onSubmit={() => void submit()}
        onDiscard={() => {
          reset(toValues(data.settings, locales));
          setProblem(null);
        }}
      >
        <SettingsSection title={t(m.sections.weights)} description={t(m.sectionHelp.weights)}>
          <SettingsRow columns={3}>
            {ORIGIN_WEIGHT_KEYS.map((key) => (
              <DecimalControl
                key={key}
                control={control}
                name={`origin_weights.${key}`}
                id={`merch-weight-${key}`}
                label={t(m.weights[key])}
                min={0}
                max={1}
                disabled={!canWrite}
              />
            ))}
          </SettingsRow>
        </SettingsSection>
        {NUMBER_SECTIONS.map((section) => (
          <SettingsSection
            key={section.section}
            title={t(section.title)}
            description={t(section.description)}
          >
            {section.rows.map((row) => (
              <SettingsRow
                key={row.map((field) => field.key).join()}
                columns={row.length > 1 ? 2 : 1}
              >
                {row.map((field) => (
                  <FieldControl
                    key={field.key}
                    control={control}
                    section={section.section}
                    field={field}
                    disabled={!canWrite}
                  />
                ))}
              </SettingsRow>
            ))}
            {section.section === 'copurchase' && canWrite ? (
              <SettingsRow>
                <div className="flex items-center justify-between gap-6">
                  <p className="text-muted-fg text-xs leading-relaxed">{t(m.recomputeBody)}</p>
                  <Button onClick={() => void recompute()}>{t(m.recompute)}</Button>
                </div>
              </SettingsRow>
            ) : null}
          </SettingsSection>
        ))}
        <SettingsSection title={t(m.sections.cache)} description={t(m.sectionHelp.cache)}>
          <SettingsRow>
            <Controller
              control={control}
              name="default_cache_ttl_seconds"
              rules={{ validate: (value) => inRange(value, 0, 86_400) }}
              render={({ field: input, fieldState }) => (
                <SettingsNumber
                  id="merch-cache-ttl"
                  label={t(m.fields.default_cache_ttl_seconds)}
                  unit={t(layout.seconds)}
                  min={0}
                  max={86_400}
                  value={input.value}
                  onChange={input.onChange}
                  onBlur={input.onBlur}
                  disabled={!canWrite}
                  invalid={fieldState.invalid}
                />
              )}
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title={t(m.sections.labels)} description={t(m.sectionHelp.labels)}>
          <SettingsRow>
            <ReasonLabels control={control} locales={locales} disabled={!canWrite} />
          </SettingsRow>
        </SettingsSection>
      </SettingsForm>
    </>
  );
}

function FieldControl({
  control,
  section,
  field,
  disabled,
}: {
  control: Control<Values>;
  section: NumberSection;
  field: Field;
  disabled: boolean;
}) {
  const t = useT();
  const id = `merch-${section}-${field.key}`;
  const name = `${section}.${field.key}` as const;
  const label = t(m.fields[field.label]);
  const hint = help[field.label];
  if (field.kind === 'decimal') {
    return (
      <DecimalControl
        control={control}
        name={name}
        id={id}
        label={label}
        min={field.min}
        max={field.max}
        {...(field.unit === undefined ? {} : { unit: t(field.unit) })}
        {...(hint === undefined ? {} : { help: t(hint) })}
        disabled={disabled}
      />
    );
  }
  if (field.kind === 'switch') {
    return (
      <Controller
        control={control}
        name={name}
        render={({ field: input }) => (
          <SettingsSwitch
            id={id}
            label={label}
            disabled={disabled}
            checked={input.value === true}
            onCheckedChange={input.onChange}
          />
        )}
      />
    );
  }
  if (field.kind === 'select') {
    return (
      <Controller
        control={control}
        name={name}
        render={({ field: input }) => (
          <SettingsField id={id} label={label}>
            {(props) => (
              <Select
                {...props}
                disabled={disabled}
                value={String(input.value)}
                onValueChange={input.onChange}
                options={field.options.map((value) => ({ value, label: t(m.options[value]) }))}
              />
            )}
          </SettingsField>
        )}
      />
    );
  }
  const { min, max } = field;
  return (
    <Controller
      control={control}
      name={name}
      rules={{ validate: (value) => inRange(String(value), min, max) }}
      render={({ field: input, fieldState }) => (
        <SettingsNumber
          id={id}
          label={label}
          {...(hint === undefined ? {} : { help: t(hint) })}
          {...(field.unit === undefined ? {} : { unit: t(field.unit) })}
          min={min}
          max={max}
          value={String(input.value)}
          onChange={input.onChange}
          onBlur={input.onBlur}
          disabled={disabled}
          invalid={fieldState.invalid}
        />
      )}
    />
  );
}

/** A number with decimals (weights, confidence, lift, price slack) inside its range. */
function DecimalControl({
  control,
  name,
  id,
  label,
  help: hint,
  unit = '',
  min,
  max,
  disabled,
}: {
  control: Control<Values>;
  name: `origin_weights.${string}` | `${NumberSection}.${string}`;
  id: string;
  label: string;
  help?: string;
  unit?: string;
  min: number;
  max: number;
  disabled: boolean;
}) {
  const t = useT();
  return (
    <Controller
      control={control}
      name={name}
      rules={{ validate: (value) => decimalIn(String(value), min, max) }}
      render={({ field: input, fieldState }) => (
        <SettingsField
          id={id}
          label={label}
          help={hint}
          error={fieldState.invalid ? t(m.decimalRange, { min, max }) : undefined}
        >
          {(props) => (
            <UnitInput
              {...props}
              type="number"
              step="any"
              min={min}
              max={max}
              unit={unit}
              disabled={disabled}
              value={String(input.value)}
              onChange={input.onChange}
              onBlur={input.onBlur}
            />
          )}
        </SettingsField>
      )}
    />
  );
}

/** Reason code × content locale; an empty field uses the built-in text. */
function ReasonLabels({
  control,
  locales,
  disabled,
}: {
  control: Control<Values>;
  locales: readonly string[];
  disabled: boolean;
}) {
  const t = useT();
  const reasons = ruleMessages.builder.reason;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-muted-fg text-left">
          <th className="py-1 pr-3 font-normal">{t(m.reason)}</th>
          {locales.map((locale) => (
            <th key={locale} className="num py-1 pr-3 font-normal">
              {locale}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {RELATION_REASON_CODE_VALUES.map((code) => (
          <tr key={code} className="border-border border-t">
            <td className="py-1.5 pr-3">{t(reasons[code])}</td>
            {locales.map((locale) => (
              <td key={locale} className="py-1.5 pr-3">
                <Controller
                  control={control}
                  name={`reason_labels.${code}.${locale}`}
                  render={({ field: input }) => (
                    <Input
                      aria-label={t(m.labelFor, { reason: t(reasons[code]), locale })}
                      disabled={disabled}
                      maxLength={200}
                      {...input}
                    />
                  )}
                />
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
