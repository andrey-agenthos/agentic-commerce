import { callOperation } from '@commerce/api-client';
import {
  productBulkUpdate,
  type ADJUST_PRICE_MODES,
  type ADJUST_PRICE_ROUNDING,
  type ADJUST_PRICE_TARGETS,
} from '../../api/catalog-contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import type { BulkDialogProps } from '../../../../shared/list';
import { Button, Checkbox, inputClass } from '../../../../shared/ui';
import { useStoreContext } from '../../hooks/use-channels';
import { selectionInput } from '../../lib/bulk';
import { productMessages as m } from '../../lib/messages';
import { BulkDialog } from './bulk-dialog';

/** More than this many products need an explicit confirmation (§12.1). */
const CONFIRM_ABOVE = 100;
const VALUE_PATTERN = /^-?\d+(\.\d+)?$/;

type Option<T extends string> = readonly [T, typeof m.bulk.modePercent];

const MODES: readonly Option<(typeof ADJUST_PRICE_MODES)[number]>[] = [
  ['percent', m.bulk.modePercent],
  ['fixed', m.bulk.modeFixed],
  ['set', m.bulk.modeSet],
];
const ROUNDING: readonly Option<(typeof ADJUST_PRICE_ROUNDING)[number]>[] = [
  ['none', m.bulk.roundNone],
  ['x.99', m.bulk.roundNone],
  ['x.95', m.bulk.roundNone],
  ['x.00', m.bulk.roundNone],
  ['nearest_0.05', m.bulk.roundNearest],
];
const TARGETS: readonly Option<(typeof ADJUST_PRICE_TARGETS)[number]>[] = [
  ['price', m.bulk.applyPrice],
  ['compare_at', m.bulk.applyCompare],
  ['price_to_compare_at', m.bulk.applyBoth],
];

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  const t = useT();
  return (
    <label className="flex flex-col gap-1">
      {label}
      <select
        className={inputClass}
        value={value}
        onChange={(event) => {
          onChange(event.target.value as T);
        }}
      >
        {options.map(([option, text]) => (
          <option key={option} value={option}>
            {option.startsWith('x.') ? option : t(text)}
          </option>
        ))}
      </select>
    </label>
  );
}

/** "Adjust prices…": channel, mode, value, rounding and target, with a dry-run preview (§8.19, §12.1). */
export function AdjustPricesDialog(props: BulkDialogProps) {
  const t = useT();
  const { channels } = useStoreContext(props.api);
  const [channel, setChannel] = useState(
    props.request.kind === 'all_matching' ? (props.request.channel ?? '') : '',
  );
  const [mode, setMode] = useState<(typeof ADJUST_PRICE_MODES)[number]>('percent');
  const [value, setValue] = useState('');
  const [rounding, setRounding] = useState<(typeof ADJUST_PRICE_ROUNDING)[number]>('none');
  const [applyTo, setApplyTo] = useState<(typeof ADJUST_PRICE_TARGETS)[number]>('price');
  const [confirmed, setConfirmed] = useState(false);
  const channelSlug = channel || channels[0]?.slug || '';
  const input = (dryRun: boolean) => ({
    ...selectionInput(props.request),
    operations: [
      {
        op: 'adjust_price' as const,
        channel: channelSlug,
        mode,
        value,
        rounding,
        apply_to: applyTo,
      },
    ],
    error_policy: 'reject_failed_rows' as const,
    dry_run: dryRun,
  });
  const preview = useMutation({
    mutationFn: () => callOperation(props.api, productBulkUpdate, input(true)),
  });
  const large = props.count > CONFIRM_ABOVE;

  return (
    <BulkDialog
      title={t(m.bulk.adjustTitle, { count: props.count })}
      confirmLabel={t(m.bulk.apply)}
      canRun={VALUE_PATTERN.test(value) && channelSlug !== '' && (!large || confirmed)}
      rows={props.rows}
      onClose={props.onClose}
      onDone={props.onDone}
      run={() => callOperation(props.api, productBulkUpdate, input(false))}
      extraActions={
        <Button
          disabled={!VALUE_PATTERN.test(value) || channelSlug === '' || preview.isPending}
          onClick={() => {
            preview.mutate();
          }}
        >
          {t(m.bulk.preview)}
        </Button>
      }
    >
      <label className="flex flex-col gap-1">
        {t(m.bulk.channel)}
        <select
          className={inputClass}
          value={channelSlug}
          onChange={(event) => {
            setChannel(event.target.value);
          }}
        >
          {channels.map((item) => (
            <option key={item.slug} value={item.slug}>
              {t(m.channelLabel, { name: item.name, code: item.code })}
            </option>
          ))}
        </select>
      </label>
      <Select label={t(m.bulk.mode)} value={mode} options={MODES} onChange={setMode} />
      <div className="flex flex-col gap-1">
        <label htmlFor="adjust-value">{t(m.bulk.value)}</label>
        <input
          id="adjust-value"
          className={inputClass}
          inputMode="decimal"
          value={value}
          aria-describedby="adjust-value-hint"
          aria-invalid={value !== '' && !VALUE_PATTERN.test(value)}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
        <span id="adjust-value-hint" className="text-muted-fg text-xs">
          {t(m.bulk.valueHint)}
        </span>
      </div>
      <Select
        label={t(m.bulk.rounding)}
        value={rounding}
        options={ROUNDING}
        onChange={setRounding}
      />
      <Select label={t(m.bulk.applyTo)} value={applyTo} options={TARGETS} onChange={setApplyTo} />
      {preview.data ? (
        <p role="status">
          {t(m.bulk.previewResult, { ok: preview.data.ok, failed: preview.data.failed })}
        </p>
      ) : null}
      {large ? (
        <label className="flex items-center gap-2">
          <Checkbox checked={confirmed} onCheckedChange={setConfirmed} />
          {t(m.bulk.confirmLarge)}
        </label>
      ) : null}
    </BulkDialog>
  );
}
