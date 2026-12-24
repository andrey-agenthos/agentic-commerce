import type { Attribute } from '@commerce/contracts';
import { Lock } from 'lucide-react';
import { useId } from 'react';
import { useFormContext } from 'react-hook-form';
import { Card, SelectField, SwitchField, TextField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Input } from '../../../shared/ui';
import { CONFIG_FIELDS } from '../lib/attribute-form';
import { type InputType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';
import { INPUT_TYPE_ICONS } from '../lib/renderer/icons';

export type GroupOption = { value: string; label: string };

function LockedType({ type }: { type: InputType }) {
  const t = useT();
  const id = useId();
  const Icon = INPUT_TYPE_ICONS[type];
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {t(m.detail.inputType)}
      </label>
      <div className="relative">
        <Icon
          aria-hidden="true"
          className="text-muted-fg pointer-events-none absolute top-2 left-2.5 size-4"
        />
        <Input
          id={id}
          disabled
          className="px-8"
          value={t(m.types[type])}
          aria-describedby={`${id}-hint`}
        />
        <Lock
          aria-hidden="true"
          className="text-muted-fg pointer-events-none absolute top-2 right-2.5 size-4"
        />
      </div>
      <p id={`${id}-hint`} className="text-muted-fg text-xs">
        {t(m.detail.typeLocked)}
      </p>
    </div>
  );
}

export function GeneralCard({
  attribute,
  groups,
  hasMenu,
}: {
  attribute: Attribute;
  /** The page's menu has "Change slug…"; the dialog over another page has no menu. */
  hasMenu: boolean;
  groups: readonly GroupOption[];
}) {
  const t = useT();
  const { control } = useFormContext();
  const slugLocked = attribute.assigned_type_count > 0;
  return (
    <Card
      title={t(m.cards.general)}
      control={control}
      fields={['name', 'slug', 'description', 'group_id', 'external_reference']}
    >
      <TextField name="name" label={t(m.fields.name)} />
      <TextField
        name="slug"
        label={t(m.fields.slug)}
        mono
        disabled={slugLocked}
        hint={t(
          !slugLocked ? m.fields.slugHint : hasMenu ? m.detail.slugLocked : m.dialogs.slugLocked,
        )}
      />
      <LockedType type={attribute.input_type} />
      <SelectField
        name="group_id"
        label={t(m.fields.group)}
        options={[{ value: '', label: t(m.fields.noGroup) }, ...groups]}
      />
      <TextField name="description" label={t(m.fields.description)} multiline />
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

export function SearchCard({ type }: { type: InputType }) {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.search)}
      control={control}
      fields={['storefront_search_weight', 'value_sort']}
    >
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
