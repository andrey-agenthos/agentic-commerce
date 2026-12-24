import { operationQueryOptions } from '@commerce/api-client';
import {
  MAX_RENDERED_NUMBER_LENGTH,
  numberFormatTokens,
  storeSettingsPreviewNumber,
  type NumberFormatInput,
  type NumberFormatKindName,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { TokenField } from '../../../shared/inputs';
import { SettingsField, SettingsRow, SettingsSection } from '../../../shared/settings';
import { Input, Select } from '../../../shared/ui';
import type { SectionFormState } from '../hooks/use-section-form';
import { settingsMessages } from '../lib/messages';
import {
  SAMPLE_CHANNEL,
  SAMPLE_ORDER,
  numberProblem,
  numberTokens,
  sampleNumber,
} from '../lib/number-tokens';
import { useSettingValue } from './bound-field';

const m = settingsMessages.numbering;
/** Longest format the API accepts. */
const MAX_FORMAT = 64;
/** Numbers shown after the next one, so the counting is visible. */
const FOLLOWING = 2;

type Props = {
  kind: NumberFormatKindName;
  form: SectionFormState;
  /** Numbers of test environments start with this. */
  testPrefix: string;
};

/** How one kind of document is numbered: the format with its placeholders, counting, and a preview. */
export function NumberFormatSection({ kind, form, testPrefix }: Props) {
  const t = useT();
  const base = `number_formats.${kind}`;
  const format = useSettingValue(form, `${base}.format`);
  const start = useSettingValue(form, `${base}.start`);
  const reset = useSettingValue(form, `${base}.reset`);
  const scope = useSettingValue(form, `${base}.scope`);
  const stored = form.settings.number_formats[kind];
  const spec = {
    format: format.value,
    start: Number(start.value),
    reset: reset.value,
    scope: scope.value,
  } as NumberFormatInput;
  const problem = numberProblem(kind, spec);
  const disabled = !form.canWrite;

  // The API knows where the stored sequence is; one per channel or order has no single next number.
  const sharedSequence =
    stored.scope === 'environment' && !numberFormatTokens(stored.format).includes('channel_code');
  const { data: next } = useQuery({
    ...operationQueryOptions(form.client, storeSettingsPreviewNumber, { kind }),
    enabled: sharedSequence,
    retry: false,
  });
  // Another way of counting is another sequence, which begins at the first number.
  const sameSequence = spec.reset === stored.reset && spec.scope === stored.scope;
  const first = Math.max(sameSequence ? (next?.next_value ?? 1) : 1, spec.start || 1);

  const tokens = numberTokens(kind).map((item) => ({
    token: item.token,
    label: t(item.label),
    description: t(item.help),
  }));
  const perOrder = kind === 'fulfillment' || stored.scope === 'order';
  const resets = [
    { value: 'never', label: t(m.resetNever) },
    { value: 'yearly', label: t(m.resetYearly) },
    { value: 'monthly', label: t(m.resetMonthly) },
    ...(perOrder ? [{ value: 'per_order', label: t(m.resetPerOrder) }] : []),
  ];
  const scopes = [
    { value: 'environment', label: t(m.scopeEnvironment) },
    { value: 'channel', label: t(m.scopeChannel) },
    ...(perOrder ? [{ value: 'order', label: t(m.scopeOrder) }] : []),
  ];

  return (
    <SettingsSection title={t(m[kind])} description={t(m.help[kind])}>
      <SettingsRow>
        <SettingsField
          id={`settings-${base}.format`}
          label={t(m.format)}
          error={
            form.errorOf(`${base}.format`) ??
            (problem ? t(m.problem[problem], { max: MAX_RENDERED_NUMBER_LENGTH }) : undefined)
          }
        >
          {(control) => (
            <TokenField
              {...control}
              value={format.value}
              onChange={format.onChange}
              onBlur={format.onBlur}
              tokens={tokens}
              maxLength={MAX_FORMAT}
              disabled={disabled}
            />
          )}
        </SettingsField>
        {problem ? null : (
          <NumberPreview
            format={format.value}
            first={first}
            timeZone={form.settings.timezone}
            testPrefix={testPrefix}
          />
        )}
      </SettingsRow>
      <SettingsRow columns={3}>
        <SettingsField
          id={`settings-${base}.start`}
          label={t(m.start)}
          help={t(m.startHint)}
          error={form.errorOf(`${base}.start`)}
        >
          {(control) => (
            <Input
              {...control}
              type="number"
              min={1}
              disabled={disabled}
              value={start.value}
              onBlur={start.onBlur}
              onChange={(event) => {
                start.onChange(event.target.value);
              }}
            />
          )}
        </SettingsField>
        <SettingsField
          id={`settings-${base}.reset`}
          label={t(m.reset)}
          help={t(m.resetHint)}
          error={form.errorOf(`${base}.reset`)}
        >
          {(control) => (
            <Select
              {...control}
              disabled={disabled}
              value={reset.value}
              onValueChange={reset.onChange}
              options={resets}
            />
          )}
        </SettingsField>
        <SettingsField
          id={`settings-${base}.scope`}
          label={t(m.scope)}
          help={t(m.scopeHint)}
          error={form.errorOf(`${base}.scope`)}
        >
          {(control) => (
            <Select
              {...control}
              disabled={disabled}
              value={scope.value}
              onValueChange={scope.onChange}
              options={scopes}
            />
          )}
        </SettingsField>
      </SettingsRow>
    </SettingsSection>
  );
}

type PreviewProps = { format: string; first: number; timeZone: string; testPrefix: string };

/** The next numbers in this format, updated while it is typed. */
function NumberPreview({ format, first, timeZone, testPrefix }: PreviewProps) {
  const t = useT();
  const now = new Date();
  const numberAt = (offset: number) =>
    testPrefix + sampleNumber(format, first + offset, timeZone, now);
  const used = numberFormatTokens(format);
  const following = Array.from({ length: FOLLOWING }, (_, index) => numberAt(index + 1));
  return (
    <div className="bg-panel border-border flex flex-col gap-1 rounded-md border px-3 py-2.5">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="text-muted-fg text-xs">{t(m.next)}</span>
        <output className="font-mono font-medium">{numberAt(0)}</output>
        <span className="text-muted-fg font-mono text-xs">
          {t(m.then, { numbers: following.join(', ') })}
        </span>
      </p>
      {used.includes('channel_code') || used.includes('order_number') || testPrefix ? (
        <p className="text-muted-fg flex flex-wrap gap-x-1 text-xs">
          {used.includes('channel_code') ? (
            <span>{t(m.sampleChannel, { code: SAMPLE_CHANNEL })}</span>
          ) : null}
          {used.includes('order_number') ? (
            <span>{t(m.sampleOrder, { number: SAMPLE_ORDER })}</span>
          ) : null}
          {testPrefix ? <span>{t(m.testPrefix, { prefix: testPrefix })}</span> : null}
        </p>
      ) : null}
    </div>
  );
}
