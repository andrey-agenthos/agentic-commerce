import type { Attribute } from '@commerce/contracts';
import { useFormContext, useWatch } from 'react-hook-form';
import { Card, SelectField, SwitchField, TextField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { CONFIG_FIELDS } from '../lib/attribute-form';
import { isFacetable, UNIQUE_TYPES, type InputType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

type GroupOption = { value: string; label: string };

export function BasicsCard({
  attribute,
  groups,
  slugLocked,
  onChangeSlug,
}: {
  attribute: Attribute | null;
  groups: readonly GroupOption[];
  slugLocked: boolean;
  onChangeSlug: () => void;
}) {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.basics)}
      control={control}
      fields={['name', 'slug', 'description', 'group_id', 'external_reference']}
    >
      <TextField name="name" label={t(m.fields.name)} />
      <TextField
        name="slug"
        label={t(m.fields.slug)}
        mono
        disabled={slugLocked}
        hint={
          slugLocked && attribute ? (
            <button type="button" className="underline" onClick={onChangeSlug}>
              {t(m.detail.slugLocked)}
            </button>
          ) : undefined
        }
      />
      <TextField name="description" label={t(m.fields.description)} multiline />
      <SelectField
        name="group_id"
        label={t(m.fields.group)}
        options={[{ value: '', label: t(m.fields.noGroup) }, ...groups]}
      />
      <TextField name="external_reference" label={t(m.fields.externalReference)} />
    </Card>
  );
}

export function EditorCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card title={t(m.cards.editor)} control={control} fields={['help_text', 'placeholder']}>
      <TextField name="help_text" label={t(m.fields.helpText)} />
      <TextField name="placeholder" label={t(m.fields.placeholder)} />
    </Card>
  );
}

/** The `input_config` keys of the attribute's type (F06 §12.3.1), one editor per key. */
export function ValidationCard({ type }: { type: InputType }) {
  const t = useT();
  const { control } = useFormContext();
  const specs = CONFIG_FIELDS[type] ?? [];
  if (specs.length === 0) return null;
  return (
    <Card title={t(m.cards.validation)} control={control} fields={['config']}>
      {specs.map((spec) =>
        spec.kind === 'boolean' ? (
          <SwitchField key={spec.key} name={`config.${spec.key}`} label={t(spec.label)} />
        ) : spec.kind === 'select' ? (
          <SelectField
            key={spec.key}
            name={`config.${spec.key}`}
            label={t(spec.label)}
            options={(spec.options ?? []).map((option) => ({
              value: option.value,
              label: t(option.label),
            }))}
          />
        ) : (
          <TextField key={spec.key} name={`config.${spec.key}`} label={t(spec.label)} />
        ),
      )}
    </Card>
  );
}

export function StorefrontCard({ type }: { type: InputType }) {
  const t = useT();
  const { control } = useFormContext();
  const visible = useWatch({ control, name: 'visible_in_storefront' }) === true;
  return (
    <Card
      title={t(m.cards.storefront)}
      control={control}
      fields={[
        'visible_in_storefront',
        'filterable_in_storefront',
        'badge_in_storefront',
        'storefront_search_weight',
        'value_sort',
      ]}
    >
      <SwitchField name="visible_in_storefront" label={t(m.fields.visible)} />
      <SwitchField
        name="filterable_in_storefront"
        label={t(m.fields.filterable)}
        disabled={!visible || !isFacetable(type)}
      />
      <SwitchField
        name="badge_in_storefront"
        label={t(m.fields.badge)}
        hint={t(m.fields.badgeHint)}
        disabled={!visible}
      />
      <SelectField
        name="storefront_search_weight"
        label={t(m.fields.searchWeight)}
        disabled={type === 'file'}
        options={(['none', 'low', 'medium', 'high'] as const).map((weight) => ({
          value: weight,
          label: t(m.weights[weight]),
        }))}
      />
      <SelectField
        name="value_sort"
        label={t(m.fields.valueSort)}
        options={(['manual', 'alphabetical', 'numeric_aware'] as const).map((sort) => ({
          value: sort,
          label: t(m.valueSorts[sort]),
        }))}
      />
    </Card>
  );
}

export function DashboardCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.dashboard)}
      control={control}
      fields={['filterable_in_dashboard', 'available_in_grid']}
    >
      <SwitchField name="filterable_in_dashboard" label={t(m.fields.filterableDashboard)} />
      <SwitchField name="available_in_grid" label={t(m.fields.availableInGrid)} />
    </Card>
  );
}

export function RequirementsCard({ type }: { type: InputType }) {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.requirements)}
      control={control}
      fields={['value_required', 'is_unique']}
    >
      <SwitchField
        name="value_required"
        label={t(m.fields.required)}
        hint={t(m.fields.requiredHint)}
      />
      <SwitchField
        name="is_unique"
        label={t(m.fields.unique)}
        hint={t(m.fields.uniqueHint)}
        disabled={!UNIQUE_TYPES.includes(type)}
      />
    </Card>
  );
}
