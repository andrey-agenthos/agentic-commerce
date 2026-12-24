import { FileText, Package, UserRound, type LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import { Card, SelectField, TextField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { slugOf } from '../lib/attribute-form';
import type { CreateValues } from '../lib/create-form';
import {
  ATTRIBUTE_KINDS,
  ENTITY_TYPES,
  INPUT_TYPE_GROUPS,
  isFacetable,
  isReferenceType,
  unitOptions,
  UNIQUE_TYPES,
  UNITS,
  type AttributeKind,
  type InputType,
} from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';
import { INPUT_TYPE_ICONS } from '../lib/renderer/icons';
import type { GroupOption } from './attribute-cards';

const SYSTEMS = ['none', ...Object.keys(UNITS), 'custom'] as (keyof typeof m.unitSystems)[];

function UnitFields() {
  const t = useT();
  const { control, setValue } = useFormContext<CreateValues>();
  const system = useWatch({ control, name: 'unit_system' });
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <SelectField
        name="unit_system"
        label={t(m.fields.unitSystem)}
        options={SYSTEMS.map((value) => ({ value, label: t(m.unitSystems[value]) }))}
        onSelected={() => {
          setValue('unit', '', { shouldDirty: true });
          setValue('unit_label', '', { shouldDirty: true });
        }}
      />
      {system === 'none' ? null : system === 'custom' ? (
        <TextField name="unit_label" label={t(m.fields.unitLabel)} />
      ) : (
        <SelectField name="unit" label={t(m.fields.unit)} options={unitOptions(system)} />
      )}
    </div>
  );
}

/** Name, slug, input type and the fields the type cannot be created without (F06 §12.2). */
export function CreateGeneralCard({ groups }: { groups: readonly GroupOption[] }) {
  const t = useT();
  const { control, getValues, setValue } = useFormContext<CreateValues>();
  const type = useWatch({ control, name: 'input_type' });
  return (
    <Card
      title={t(m.cards.general)}
      control={control as never}
      fields={['name', 'slug', 'input_type', 'unit', 'unit_label', 'group_id', 'description']}
    >
      <TextField
        name="name"
        label={t(m.fields.name)}
        // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: the create page opens on its first field
        autoFocus
        onEdited={(next, previous) => {
          // The slug follows the name until the user writes their own.
          if (getValues('slug') === slugOf(previous)) setValue('slug', slugOf(next));
        }}
      />
      <TextField name="slug" label={t(m.fields.slug)} mono hint={t(m.fields.slugHint)} />
      <SelectField
        name="input_type"
        label={t(m.detail.inputType)}
        options={INPUT_TYPE_GROUPS.flatMap((group) =>
          group.types.map((value) => {
            const Icon = INPUT_TYPE_ICONS[value];
            return {
              value,
              label: t(m.types[value]),
              icon: <Icon aria-hidden="true" className="size-4" />,
              description: t(m.typeHints[value]),
              group: t(group.label),
            };
          }),
        )}
        onSelected={(next) => {
          const picked = next as InputType;
          if (!isFacetable(picked)) setValue('filterable_in_storefront', false);
          if (!UNIQUE_TYPES.includes(picked)) setValue('is_unique', false);
        }}
      />
      {isReferenceType(type) ? (
        <SelectField
          name="entity_type"
          label={t(m.fields.entityType)}
          options={ENTITY_TYPES.map((value) => ({ value, label: t(m.entities[value]) }))}
        />
      ) : null}
      {type === 'numeric' ? <UnitFields /> : null}
      <SelectField
        name="group_id"
        label={t(m.fields.group)}
        options={[{ value: '', label: t(m.fields.noGroup) }, ...groups]}
      />
      <TextField name="description" label={t(m.fields.description)} multiline />
    </Card>
  );
}

const KIND_ICONS: Readonly<Record<AttributeKind, LucideIcon>> = {
  product_type: Package,
  page_type: FileText,
  customer_type: UserRound,
};

function KindCard({ kind, label }: { kind: AttributeKind; label: string }) {
  const t = useT();
  const id = useId();
  const Icon = KIND_ICONS[kind];
  return (
    <label
      htmlFor={id}
      className="border-border hover:border-border-strong has-[[data-state=checked]]:border-accent has-[[data-state=checked]]:glow-selected flex cursor-pointer items-start gap-3 rounded-lg border p-3"
    >
      <Icon aria-hidden="true" className="text-muted-fg mt-0.5 size-4 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-medium">
          {label}
        </span>
        <span id={`${id}-hint`} className="text-muted-fg text-xs">
          {t(m.usedForHints[kind])}
        </span>
      </span>
      <RadioGroupItem
        id={id}
        value={kind}
        className="mt-0.5"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
      />
    </label>
  );
}

/** What the attribute describes: fixed once it exists. */
export function UsedForCard() {
  const t = useT();
  const { control } = useFormContext<CreateValues>();
  const { field } = useController({ control, name: 'attribute_type' });
  return (
    <Card title={t(m.detail.usedFor)}>
      <RadioGroup
        aria-label={t(m.detail.usedFor)}
        value={field.value}
        onValueChange={field.onChange}
      >
        {ATTRIBUTE_KINDS.map((entry) => (
          <KindCard key={entry.value} kind={entry.value} label={t(entry.label)} />
        ))}
      </RadioGroup>
    </Card>
  );
}
