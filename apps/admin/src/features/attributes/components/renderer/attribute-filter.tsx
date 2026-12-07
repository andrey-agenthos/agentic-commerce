import type { Attribute } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EntityPicker, type PickerOption } from '../../../../shared/inputs';
import { useT } from '../../../../shared/i18n';
import { Button, Combobox, Input, Select } from '../../../../shared/ui';
import { choiceOptionsQuery } from '../../api/queries';
import {
  emptyFilterValue,
  filterOperators,
  type FilterCondition,
  type FilterOperator,
  type FilterValue,
} from '../../lib/renderer/filter';
import { rendererMessages as m } from '../../lib/renderer/messages';
import { convertibleUnits } from '../../lib/renderer/units';
import { referenceSearch, type EditorContext } from './editors';

type AttributeFilterProps = {
  attribute: Attribute;
  condition: FilterCondition | null;
  onChange: (condition: FilterCondition) => void;
  context: EditorContext;
  /** `dashboard` also offers plain-text conditions (list filters only). */
  usage?: 'dashboard' | 'rules';
};

const field = (value: FilterValue, key: string): unknown => (value as Record<string, unknown>)[key];
const text = (value: unknown) => (typeof value === 'string' ? value : '');

/**
 * Filter mode (F06 §12.4.3): a condition on one attribute for list filters, smart-collection rules,
 * promotion predicates and facet configuration. It emits `{attribute, operator, value}`; types that
 * are not filterable render nothing.
 */
export function AttributeFilter({
  attribute,
  condition,
  onChange,
  context,
  usage = 'rules',
}: AttributeFilterProps) {
  const t = useT();
  const operators = filterOperators(attribute.input_type, usage);
  const choiceType =
    attribute.input_type === 'dropdown' ||
    attribute.input_type === 'swatch' ||
    attribute.input_type === 'multiselect';
  // Filter mode also lists archived values (labelled), so the list is not restricted to live ones.
  const values = useQuery({
    ...choiceOptionsQuery(context.client, context.client.environmentId, attribute.id, ''),
    enabled: choiceType,
  });
  const [picked, setPicked] = useState<PickerOption[]>([]);
  const first = operators[0];
  if (first === undefined) return null;
  const operator: FilterOperator = condition?.operator ?? first;
  const value: FilterValue = condition?.value ?? emptyFilterValue(attribute.input_type, operator);
  const emit = (next: FilterValue, op: FilterOperator = operator) => {
    onChange({ attribute: attribute.id, operator: op, value: next });
  };
  const noValue = operator === 'is_set' || operator === 'is_not_set';
  const units = convertibleUnits(attribute.unit_system, attribute.unit);

  let editor: React.ReactNode;
  if (noValue) editor = null;
  else if (choiceType) {
    const ids = (field(value, 'value_ids') as string[] | undefined) ?? [];
    editor = (
      <Combobox
        label={t(m.filter.value)}
        multiple
        emptyLabel={t(m.noOptions)}
        options={(values.data?.items ?? []).map((item) => ({ value: item.id, label: item.name }))}
        value={ids}
        onChange={(next) => {
          emit({ value_ids: next });
        }}
      />
    );
  } else if (attribute.input_type === 'boolean') {
    const current = field(value, 'bool') as boolean | null | undefined;
    editor = (
      <div role="radiogroup" aria-label={t(m.filter.value)} className="flex gap-1">
        {[
          { v: true, label: t(m.yes) },
          { v: false, label: t(m.no) },
          { v: null, label: t(m.any) },
        ].map((choice) => (
          <Button
            key={String(choice.v)}
            role="radio"
            size="sm"
            aria-checked={current === choice.v}
            variant={current === choice.v ? 'primary' : 'secondary'}
            onClick={() => {
              emit({ bool: choice.v });
            }}
          >
            {choice.label}
          </Button>
        ))}
      </div>
    );
  } else if (operator === 'within_last' || operator === 'within_next') {
    editor = (
      <Input
        aria-label={t(m.filter.days)}
        inputMode="numeric"
        value={typeof field(value, 'days') === 'number' ? String(field(value, 'days')) : ''}
        onChange={(event) => {
          emit({ days: Number(event.target.value) || 0 });
        }}
      />
    );
  } else if (attribute.input_type === 'reference' || attribute.input_type === 'multi_reference') {
    editor = (
      <EntityPicker
        label={t(m.filter.value)}
        multiple
        value={picked}
        queryKey={['attribute-reference', attribute.id]}
        search={referenceSearch(context, attribute)}
        onChange={(next) => {
          setPicked(next);
          emit({ ids: next.map((item) => item.id) });
        }}
      />
    );
  } else if (operator === 'equals' || operator === 'contains' || operator === 'starts_with') {
    editor = (
      <Input
        aria-label={t(m.filter.text)}
        value={text(field(value, 'text'))}
        onChange={(event) => {
          emit({ text: event.target.value });
        }}
      />
    );
  } else {
    // between / ≥ / ≤ / = / after / before: From and To (dates or numbers with a unit).
    const from = text(field(value, 'from'));
    const to = text(field(value, 'to'));
    const unit = text(field(value, 'unit')) || attribute.unit || '';
    const set = (patch: { from?: string; to?: string; unit?: string }) => {
      const next = { from, to, ...(unit === '' ? {} : { unit }), ...patch };
      emit(Object.fromEntries(Object.entries(next).filter(([, item]) => item !== '')));
    };
    const showFrom = operator !== 'lte' && operator !== 'before';
    const showTo = operator === 'between' || operator === 'lte' || operator === 'before';
    editor = (
      <div className="flex items-center gap-1">
        {showFrom ? (
          <Input
            aria-label={t(m.filter.from)}
            value={from}
            onChange={(event) => {
              set({ from: event.target.value });
            }}
          />
        ) : null}
        {showTo ? (
          <Input
            aria-label={t(m.filter.to)}
            value={to}
            onChange={(event) => {
              set({ to: event.target.value });
            }}
          />
        ) : null}
        {attribute.input_type === 'numeric' && units.length > 1 ? (
          <Select
            aria-label={t(m.unitLabel, { name: attribute.name })}
            className="w-24"
            value={unit}
            options={units.map((item) => ({ value: item, label: item }))}
            onValueChange={(next) => {
              set({ unit: next });
            }}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2" data-testid={`attribute-filter-${attribute.slug}`}>
      {operators.length > 1 ? (
        <Select
          aria-label={t(m.filter.operator)}
          value={operator}
          options={operators.map((op) => ({ value: op, label: t(m.filter.operators[op]) }))}
          onValueChange={(next) => {
            const op = next as FilterOperator;
            emit(emptyFilterValue(attribute.input_type, op), op);
          }}
        />
      ) : null}
      {editor}
    </div>
  );
}
