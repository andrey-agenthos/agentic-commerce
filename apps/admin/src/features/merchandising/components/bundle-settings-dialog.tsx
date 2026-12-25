import { callOperation } from '@commerce/api-client';
import {
  BUNDLE_ALLOCATION_METHOD_VALUES,
  BUNDLE_KIND_VALUES,
  BUNDLE_PRICE_ROUNDING_VALUES,
  BUNDLE_PRICE_STRATEGY_VALUES,
  BUNDLE_RETURN_POLICY_VALUES,
  bundleUpdateDefinition,
  type BundleDefinition,
} from '@commerce/contracts';
import { useId, useState } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { useBundleSave, type BundleChannel, type Client } from '../api/bundle-queries';
import { amountOf, filledAmounts, isAmount } from '../lib/bundle-form';
import { bundleMessages as m } from '../lib/bundle-messages';

type Flag = 'ship_together' | 'show_components_on_documents' | 'discountable';
const FLAGS: readonly { key: Flag; label: MessageDescriptor }[] = [
  { key: 'ship_together', label: m.settings.shipTogether },
  { key: 'show_components_on_documents', label: m.settings.showComponents },
  { key: 'discountable', label: m.settings.discountable },
];

/** A labelled select over the values of one enum. */
function Choice<Value extends string>({
  label,
  help,
  value,
  values,
  labels,
  onChange,
}: {
  label: string;
  help?: string;
  value: Value;
  values: readonly Value[];
  labels: Record<Value, MessageDescriptor>;
  onChange: (value: Value) => void;
}) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      <Select
        aria-label={label}
        value={value}
        onValueChange={(next) => {
          onChange(next as Value);
        }}
        options={values.map((item) => ({ value: item, label: t(labels[item]) }))}
      />
      {help === undefined ? null : <span className="text-muted-fg text-xs">{help}</span>}
    </div>
  );
}

/** Kind, price strategy, allocation, returns and document flags of a bundle (§12.2 Definition). */
export function BundleSettingsDialog({
  client,
  productId,
  definition,
  channels,
  onSaved,
  onClose,
}: {
  client: Client;
  productId: string;
  definition: BundleDefinition;
  channels: readonly BundleChannel[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const [values, setValues] = useState(definition);
  const [percent, setPercent] = useState(definition.discount_percent ?? '');
  const [amounts, setAmounts] = useState<Record<string, string>>(definition.discount_amounts);
  const [margin, setMargin] = useState(definition.min_margin_percent ?? '');
  const { run, problem, setProblem, busy } = useBundleSave(() => {
    onSaved();
    onClose();
  });
  const patch = (next: Partial<BundleDefinition>) => {
    setValues((previous) => ({ ...previous, ...next }));
  };
  const strategy = values.price_strategy;
  const between = (text: string) =>
    isAmount(text) && Number(amountOf(text)) > 0 && Number(amountOf(text)) < 100;

  const save = () => {
    const percentWrong = strategy === 'sum_minus_percent' && !between(percent);
    if (percentWrong || (margin.trim() !== '' && !between(margin))) {
      setProblem(t(m.settings.percentInvalid));
      return;
    }
    if (
      strategy === 'sum_minus_amount' &&
      channels.some((channel) => !isAmount(amounts[channel.id] ?? ''))
    ) {
      setProblem(t(m.settings.amountInvalid));
      return;
    }
    void run(() =>
      callOperation(client, bundleUpdateDefinition, {
        product_id: productId,
        bundle_kind: values.bundle_kind,
        price_strategy: strategy,
        ...(strategy === 'sum_minus_percent' ? { discount_percent: amountOf(percent) } : {}),
        ...(strategy === 'sum_minus_amount' ? { discount_amounts: filledAmounts(amounts) } : {}),
        price_rounding: values.price_rounding,
        allocation_method: values.allocation_method,
        return_policy: values.return_policy,
        ship_together: values.ship_together,
        show_components_on_documents: values.show_components_on_documents,
        discountable: values.discountable,
        min_margin_percent: margin.trim() === '' ? null : amountOf(margin),
        expected_version: definition.version,
      }),
    );
  };

  return (
    <Dialog
      open
      variant="large"
      title={t(m.settings.title)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4 px-1 pb-1">
        <fieldset className="text-sm">
          <legend className="mb-2 font-medium">{t(m.strategy.label)}</legend>
          <RadioGroup
            aria-label={t(m.strategy.label)}
            value={strategy}
            onValueChange={(next) => {
              patch({ price_strategy: next as BundleDefinition['price_strategy'] });
            }}
          >
            {BUNDLE_PRICE_STRATEGY_VALUES.map((item) => (
              <div key={item} className="flex items-start gap-2">
                <RadioGroupItem
                  id={`${id}-${item}`}
                  value={item}
                  className="mt-0.5"
                  aria-describedby={`${id}-${item}-help`}
                />
                <div className="flex flex-col">
                  <label htmlFor={`${id}-${item}`}>{t(m.strategy[item])}</label>
                  <span id={`${id}-${item}-help`} className="text-muted-fg text-xs">
                    {t(m.strategyHelp[item])}
                  </span>
                </div>
              </div>
            ))}
          </RadioGroup>
        </fieldset>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {strategy === 'sum_minus_percent' ? (
            <label className="flex flex-col gap-1 text-sm">
              {t(m.settings.percent)}
              <Input
                inputMode="decimal"
                value={percent}
                onChange={(event) => {
                  setPercent(event.target.value);
                }}
              />
            </label>
          ) : null}
          {strategy === 'sum_minus_amount'
            ? channels.map((channel) => (
                <label key={channel.id} className="flex flex-col gap-1 text-sm">
                  {t(m.settings.amount, { channel: `${channel.name}, ${channel.currency}` })}
                  <Input
                    inputMode="decimal"
                    value={amounts[channel.id] ?? ''}
                    onChange={(event) => {
                      setAmounts((previous) => ({
                        ...previous,
                        [channel.id]: event.target.value,
                      }));
                    }}
                  />
                </label>
              ))
            : null}
          {strategy === 'sum_minus_percent' || strategy === 'sum_minus_amount' ? (
            <Choice
              label={t(m.rounding.label)}
              value={values.price_rounding}
              values={BUNDLE_PRICE_ROUNDING_VALUES}
              labels={m.rounding}
              onChange={(next) => {
                patch({ price_rounding: next });
              }}
            />
          ) : null}
          <Choice
            label={t(m.kind.label)}
            value={values.bundle_kind}
            values={BUNDLE_KIND_VALUES}
            labels={m.kind}
            onChange={(next) => {
              patch({ bundle_kind: next });
            }}
          />
          <Choice
            label={t(m.returns.label)}
            value={values.return_policy}
            values={BUNDLE_RETURN_POLICY_VALUES}
            labels={m.returns}
            onChange={(next) => {
              patch({ return_policy: next });
            }}
          />
          <Choice
            label={t(m.allocation.label)}
            help={t(m.allocation.help)}
            value={values.allocation_method}
            values={BUNDLE_ALLOCATION_METHOD_VALUES}
            labels={m.allocation}
            onChange={(next) => {
              patch({ allocation_method: next });
            }}
          />
          <label className="flex flex-col gap-1 text-sm">
            {t(m.settings.margin)}
            <Input
              inputMode="decimal"
              value={margin}
              onChange={(event) => {
                setMargin(event.target.value);
              }}
            />
            <span className="text-muted-fg text-xs">{t(m.settings.marginHelp)}</span>
          </label>
        </div>
        <div className="flex flex-col gap-2">
          {FLAGS.map((flag) => (
            <label key={flag.key} className="flex items-center gap-2 text-sm">
              <Switch
                checked={values[flag.key]}
                onCheckedChange={(checked) => {
                  patch({ [flag.key]: checked });
                }}
              />
              {t(flag.label)}
            </label>
          ))}
        </div>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
