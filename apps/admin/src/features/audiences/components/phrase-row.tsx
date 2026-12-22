import type { ApiClientOptions } from '@commerce/api-client';
import {
  phraseByKey,
  type AudienceMoney,
  type Phrase,
  type Place,
  type PurchaseTarget,
  type SlotDefinition,
  type SlotValue,
  type SlotValues,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useDebounced } from '../../../shared/inputs/use-debounced';
import { useI18n, useT } from '../../../shared/i18n';
import { Combobox, Input, Select } from '../../../shared/ui';
import { categorySearchQuery, groupOptionsQuery, productSearchQuery } from '../api/queries';
import { audienceMessages as m } from '../lib/messages';

export type SlotContext = {
  client: ApiClientOptions;
  environmentId: string;
  currencies: readonly string[];
  languages: readonly string[];
  disabled: boolean;
};

/** Marks where a slot sits in the formatted sentence, so each language places it itself. */
const MARK = '\u2063';

/** One sentence with its fields inside it (§8.20, §12.6). */
export function PhraseSentence(props: {
  phrase: string;
  values: SlotValues;
  onChange: (values: SlotValues) => void;
  context: SlotContext;
}) {
  const { values, onChange, context } = props;
  const t = useT();
  const phrase: Phrase | undefined = phraseByKey(props.phrase);
  if (!phrase) return null;

  const params: Record<string, string | number> = {};
  for (const [name, slot] of Object.entries(phrase.slots)) {
    params[name] = `${MARK}${name}${MARK}`;
    if (slot.type === 'integer') params[`${name}_count`] = Number(values[name]) || 0;
  }
  // Odd parts are slot names, even parts the words around them.
  const parts = t(phrase.message, params).split(MARK);

  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {parts.map((part, index) => {
        if (index % 2 === 0) {
          const words = part.trim();
          return words === '' ? null : <span key={`w${String(index)}`}>{words}</span>;
        }
        const slot = phrase.slots[part];
        const value = values[part];
        if (!slot || value === undefined) return null;
        return (
          <Fragment key={part}>
            <SlotField
              slot={slot}
              value={value}
              context={context}
              onChange={(next) => {
                onChange({ ...values, [part]: next });
              }}
            />
          </Fragment>
        );
      })}
    </span>
  );
}

function SlotField(props: {
  slot: SlotDefinition;
  value: SlotValue;
  onChange: (value: SlotValue) => void;
  context: SlotContext;
}) {
  const { slot, value, onChange, context } = props;
  const t = useT();
  const { language } = useI18n();
  const { disabled } = context;

  switch (slot.type) {
    case 'integer':
      return (
        <Input
          type="number"
          aria-label={t(slot.max >= 100 && slot.default >= 30 ? m.slot.days : m.slot.number)}
          className="w-24!"
          min={slot.min}
          max={slot.max}
          disabled={disabled}
          value={typeof value === 'number' && Number.isFinite(value) ? String(value) : ''}
          onChange={(event) => {
            onChange(event.target.value === '' ? Number.NaN : Number(event.target.value));
          }}
        />
      );
    case 'money': {
      const money = value as AudienceMoney;
      return (
        <>
          <Input
            inputMode="decimal"
            aria-label={t(m.slot.amount)}
            className="w-28!"
            disabled={disabled}
            value={money.amount}
            onChange={(event) => {
              onChange({ ...money, amount: event.target.value.replace(',', '.') });
            }}
          />
          <Select
            aria-label={t(m.slot.currency)}
            className="w-24!"
            disabled={disabled}
            value={money.currency}
            onValueChange={(currency) => {
              onChange({ ...money, currency });
            }}
            options={[...new Set([...context.currencies, money.currency])].map((code) => ({
              value: code,
              label: code,
            }))}
          />
        </>
      );
    }
    case 'purchase_target':
      return <TargetField value={value as PurchaseTarget} onChange={onChange} context={context} />;
    case 'place': {
      const place = value as Place;
      return (
        <>
          <Select
            aria-label={t(m.slot.placeKind)}
            className="w-32!"
            disabled={disabled}
            value={place.field}
            onValueChange={(field) => {
              onChange({ field: field === 'country' ? 'country' : 'city', value: '' });
            }}
            options={[
              { value: 'city', label: t(m.slot.city) },
              { value: 'country', label: t(m.slot.country) },
            ]}
          />
          <Input
            aria-label={t(place.field === 'city' ? m.slot.city : m.slot.country)}
            className={place.field === 'city' ? 'w-48!' : 'w-20!'}
            maxLength={place.field === 'city' ? 100 : 2}
            disabled={disabled}
            value={place.value}
            onChange={(event) => {
              const text = event.target.value;
              onChange({
                ...place,
                value: place.field === 'country' ? text.toUpperCase() : text,
              });
            }}
          />
        </>
      );
    }
    case 'language': {
      const names = new Intl.DisplayNames([language], { type: 'language' });
      return (
        <Select
          aria-label={t(m.slot.language)}
          className="w-44!"
          disabled={disabled}
          value={value as string}
          onValueChange={onChange}
          options={[...new Set([...context.languages, value as string])].map((code) => ({
            value: code,
            label: names.of(code) ?? code,
          }))}
        />
      );
    }
    case 'customer_group':
      return <GroupField value={value as string} onChange={onChange} context={context} />;
    case 'tag':
      return (
        <Input
          aria-label={t(m.slot.tag)}
          className="w-40!"
          maxLength={64}
          disabled={disabled}
          value={value as string}
          onChange={(event) => {
            onChange(event.target.value);
          }}
        />
      );
  }
}

function GroupField(props: {
  value: string;
  onChange: (value: SlotValue) => void;
  context: SlotContext;
}) {
  const t = useT();
  const { context } = props;
  const groups = useQuery(groupOptionsQuery(context.client, context.environmentId));
  return (
    <Select
      aria-label={t(m.slot.group)}
      className="w-52!"
      disabled={context.disabled}
      placeholder={t(m.slot.group)}
      value={props.value}
      onValueChange={props.onChange}
      options={(groups.data?.items ?? []).map((group) => ({
        value: group.id,
        label: group.name,
      }))}
    />
  );
}

/** Picks a product or a category by searching for it. */
function TargetField(props: {
  value: PurchaseTarget;
  onChange: (value: SlotValue) => void;
  context: SlotContext;
}) {
  const { value, onChange, context } = props;
  const t = useT();
  const [text, setText] = useState('');
  const search = useDebounced(text, 250);
  const kind = value.kind === 'category' ? 'category' : 'product';
  const products = useQuery({
    ...productSearchQuery(context.client, context.environmentId, search),
    enabled: kind === 'product',
  });
  const categories = useQuery({
    ...categorySearchQuery(context.client, context.environmentId, search),
    enabled: kind === 'category',
  });
  const found = (kind === 'product' ? products.data?.items : categories.data?.items) ?? [];
  // The chosen one keeps its name when a later search no longer lists it.
  const [chosen, setChosen] = useState<{ value: string; label: string } | null>(null);
  const options = found.map((item) => ({ value: item.id, label: item.name }));

  return (
    <>
      <Select
        aria-label={t(m.slot.targetKind)}
        className="w-36!"
        disabled={context.disabled}
        value={kind}
        onValueChange={(next) => {
          setChosen(null);
          onChange({ kind: next === 'category' ? 'category' : 'product', id: '' });
        }}
        options={[
          { value: 'product', label: t(m.slot.product) },
          { value: 'category', label: t(m.slot.category) },
        ]}
      />
      <span className="w-56">
        <Combobox
          label={t(kind === 'product' ? m.slot.product : m.slot.category)}
          placeholder={t(m.slot.search)}
          emptyLabel={t(m.slot.noResults)}
          disabled={context.disabled}
          options={options}
          value={value.id === '' ? [] : [value.id]}
          labelOf={(id) => (chosen?.value === id ? chosen.label : '…')}
          onQueryChange={setText}
          onChange={([id]) => {
            setChosen(options.find((option) => option.value === id) ?? null);
            onChange({ kind, id: id ?? '' });
          }}
        />
      </span>
    </>
  );
}
