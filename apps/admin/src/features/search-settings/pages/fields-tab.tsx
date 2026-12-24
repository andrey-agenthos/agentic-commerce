import { SEARCHABLE_FIELD_VALUES, SEARCH_SORT_VALUES } from '@commerce/contracts';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { Controller, useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { SelectField, SwitchField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Select } from '../../../shared/ui';
import { IdPicker } from '../components/id-picker';
import { CheckboxGroupField, NumberField, NumberInput, TermsField } from '../components/inputs';
import { PreviewPanel } from '../components/preview-panel';
import { SettingsForm, SettingsSection } from '../components/settings-form';
import { useSearchApi } from '../hooks/use-search-api';
import { searchMessages as m } from '../lib/messages';
import type { SettingsValues } from '../lib/settings';

const SECTIONS = ['searchable_fields', 'ranking', 'typo_tolerance', 'sort_options'] as const;

/** Settings › Search › Fields & ranking (§12.9) with the live preview on the right. */
export function FieldsTab({ channel }: { channel: string | null }) {
  const t = useT();
  const sortOptions = SEARCH_SORT_VALUES.map((value) => ({ value, label: t(m.sorts[value]) }));
  return (
    <SettingsForm
      channel={channel}
      sections={SECTIONS}
      aside={<PreviewPanel mode="search" note={t(m.preview.savedSettings)} />}
    >
      <SettingsSection section="searchable_fields" title={t(m.fields.searchable)}>
        <p className="text-muted-fg text-xs">{t(m.fields.searchableHint)}</p>
        <SearchableFields />
      </SettingsSection>
      <SettingsSection section="ranking" title={t(m.fields.ranking)}>
        <div className="grid grid-cols-2 gap-3">
          <NumberField name="ranking.popularity_weight" label={t(m.fields.popularityWeight)} />
          <NumberField
            name="ranking.personalization_weight"
            label={t(m.fields.personalizationWeight)}
            hint={t(m.fields.personalizationNote)}
          />
          <NumberField name="ranking.new_arrival_boost" label={t(m.fields.newArrivalBoost)} />
          <NumberField name="ranking.new_arrival_days" label={t(m.fields.newArrivalDays)} />
          <SelectField
            name="ranking.out_of_stock"
            label={t(m.fields.outOfStock)}
            options={(['keep', 'demote', 'bottom', 'hide'] as const).map((value) => ({
              value,
              label: t(m.outOfStock[value]),
            }))}
          />
          <NumberField name="ranking.out_of_stock_factor" label={t(m.fields.outOfStockFactor)} />
        </div>
        <SwitchField
          name="ranking.exact_identifier_boost"
          label={t(m.fields.exactIdentifierBoost)}
        />
      </SettingsSection>
      <SettingsSection section="typo_tolerance" title={t(m.fields.typo)}>
        <SwitchField name="typo_tolerance.enabled" label={t(m.fields.typoEnabled)} />
        <div className="grid grid-cols-2 gap-3">
          <NumberField name="typo_tolerance.min_word_length_one_typo" label={t(m.fields.oneTypo)} />
          <NumberField
            name="typo_tolerance.min_word_length_two_typos"
            label={t(m.fields.twoTypos)}
          />
        </div>
        <TermsField name="typo_tolerance.disable_on_fields" label={t(m.fields.noTypoFields)} />
        <TermsField name="typo_tolerance.disable_on_words" label={t(m.fields.noTypoWords)} />
        <SwitchField name="typo_tolerance.allow_on_numbers" label={t(m.fields.typoNumbers)} />
      </SettingsSection>
      <SettingsSection section="sort_options" title={t(m.fields.sorts)}>
        <CheckboxGroupField
          name="sort_options.enabled"
          label={t(m.fields.enabledSorts)}
          options={sortOptions}
        />
        <div className="grid grid-cols-2 gap-3">
          <SelectField
            name="sort_options.search_default"
            label={t(m.fields.searchDefault)}
            options={sortOptions}
          />
          <SelectField
            name="sort_options.browse_default"
            label={t(m.fields.browseDefault)}
            options={sortOptions}
          />
        </div>
      </SettingsSection>
    </SettingsForm>
  );
}

/** The ordered searchable fields: field, attribute, match mode, weight. */
function SearchableFields() {
  const t = useT();
  const api = useSearchApi();
  const readOnly = useReadOnly();
  const { control } = useFormContext<SettingsValues>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'searchable_fields' });
  const rows = useWatch({ control, name: 'searchable_fields' }) ?? [];
  return (
    <div className="flex flex-col gap-2">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.fields.field)}</th>
            <th className="py-1 font-normal">{t(m.fields.mode)}</th>
            <th className="py-1 font-normal">{t(m.fields.weight)}</th>
            <th className="py-1 font-normal">
              <span className="sr-only">{t(m.common.actions)}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {fields.map((row, index) => {
            const label = t(m.common.rowLabel, { index: index + 1 });
            const current = rows[index];
            return (
              <tr key={row.id} className="border-border border-t align-top">
                <td className="flex flex-col gap-1 py-1.5 pr-2">
                  <Controller
                    control={control}
                    name={`searchable_fields.${index}.field`}
                    render={({ field }) => (
                      <Select
                        aria-label={t(m.common.rowControl, {
                          control: t(m.fields.field),
                          index: index + 1,
                        })}
                        disabled={readOnly}
                        value={field.value ?? ''}
                        onValueChange={field.onChange}
                        options={SEARCHABLE_FIELD_VALUES.map((value) => ({
                          value,
                          label: t(m.searchableFields[value]),
                        }))}
                      />
                    )}
                  />
                  {current?.field === 'attribute' ? (
                    <Controller
                      control={control}
                      name={`searchable_fields.${index}.attribute_id`}
                      render={({ field }) => (
                        <IdPicker
                          api={api}
                          entity="attribute"
                          label={t(m.common.rowControl, {
                            control: t(m.fields.attribute),
                            index: index + 1,
                          })}
                          disabled={readOnly}
                          value={field.value ? [field.value] : []}
                          onChange={(ids) => {
                            field.onChange(ids[0]);
                          }}
                        />
                      )}
                    />
                  ) : null}
                </td>
                <td className="w-36 py-1.5 pr-2">
                  <Controller
                    control={control}
                    name={`searchable_fields.${index}.mode`}
                    render={({ field }) => (
                      <Select
                        aria-label={t(m.common.rowControl, {
                          control: t(m.fields.mode),
                          index: index + 1,
                        })}
                        disabled={readOnly}
                        value={field.value ?? ''}
                        onValueChange={field.onChange}
                        options={(['full_text', 'exact'] as const).map((value) => ({
                          value,
                          label: t(m.modes[value]),
                        }))}
                      />
                    )}
                  />
                </td>
                <td className="w-24 py-1.5 pr-2">
                  <Controller
                    control={control}
                    name={`searchable_fields.${index}.weight`}
                    render={({ field }) => (
                      <NumberInput
                        label={t(m.common.rowControl, {
                          control: t(m.fields.weight),
                          index: index + 1,
                        })}
                        disabled={readOnly}
                        value={field.value}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </td>
                <td className="py-1.5 text-right whitespace-nowrap">
                  {readOnly ? null : (
                    <RowButtons
                      label={label}
                      first={index === 0}
                      last={index === fields.length - 1}
                      onMove={(delta) => {
                        move(index, index + delta);
                      }}
                      onRemove={() => {
                        remove(index);
                      }}
                    />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {readOnly ? null : (
        <Button
          type="button"
          size="sm"
          className="self-start"
          onClick={() => {
            append({ field: 'name', weight: 5, mode: 'full_text' });
          }}
        >
          {t(m.fields.add)}
        </Button>
      )}
    </div>
  );
}

/** Move up, move down and remove of one row. */
export function RowButtons({
  label,
  first,
  last,
  onMove,
  onRemove,
}: {
  label: string;
  first: boolean;
  last: boolean;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  const t = useT();
  return (
    <span className="inline-flex gap-0.5">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        disabled={first}
        aria-label={t(m.common.rowAction, { action: t(m.common.moveUp), label })}
        onClick={() => {
          onMove(-1);
        }}
      >
        <ArrowUp aria-hidden="true" className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        disabled={last}
        aria-label={t(m.common.rowAction, { action: t(m.common.moveDown), label })}
        onClick={() => {
          onMove(1);
        }}
      >
        <ArrowDown aria-hidden="true" className="size-3.5" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label={t(m.common.rowAction, { action: t(m.common.remove), label })}
        onClick={onRemove}
      >
        <Trash2 aria-hidden="true" className="size-3.5" />
      </Button>
    </span>
  );
}
