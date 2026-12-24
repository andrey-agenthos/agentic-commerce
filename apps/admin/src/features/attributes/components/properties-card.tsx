import { useId } from 'react';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Switch } from '../../../shared/ui';
import { isFacetable, UNIQUE_TYPES, type InputType } from '../lib/input-types';
import { attributesMessages } from '../lib/messages';

const m = attributesMessages.properties;

type Property = {
  name: string;
  label: MessageDescriptor;
  hint: MessageDescriptor;
  /** Only a visible attribute can be a filter or a badge. */
  needsVisible?: boolean;
  allowed?: (type: InputType) => boolean;
};

const PROPERTIES: readonly Property[] = [
  { name: 'value_required', label: m.required, hint: m.requiredHint },
  { name: 'visible_in_storefront', label: m.visible, hint: m.visibleHint },
  {
    name: 'filterable_in_storefront',
    label: m.filterable,
    hint: m.filterableHint,
    needsVisible: true,
    allowed: isFacetable,
  },
  { name: 'badge_in_storefront', label: m.badge, hint: m.badgeHint, needsVisible: true },
  {
    name: 'filterable_in_dashboard',
    label: m.filterableDashboard,
    hint: m.filterableDashboardHint,
  },
  { name: 'available_in_grid', label: m.grid, hint: m.gridHint },
  {
    name: 'is_unique',
    label: m.unique,
    hint: m.uniqueHint,
    allowed: (type) => UNIQUE_TYPES.includes(type),
  },
];

function PropertyRow({
  property,
  disabled,
  onChanged,
}: {
  property: Property;
  disabled: boolean;
  onChanged: (on: boolean) => void;
}) {
  const t = useT();
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name: property.name, control });
  return (
    <li className="flex items-start gap-3 py-2.5 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium">
          {t(property.label)}
        </label>
        <p id={`${id}-hint`} className="text-muted-fg text-xs">
          {t(property.hint)}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-hint`}
        checked={field.value === true}
        disabled={disabled || readOnly}
        onCheckedChange={(on) => {
          field.onChange(on);
          onChanged(on);
        }}
      />
    </li>
  );
}

/** What the attribute does, one switch per row (F06 §12.3): the same card creates and edits. */
export function PropertiesCard({ type }: { type: InputType }) {
  const t = useT();
  const { control, setValue } = useFormContext();
  const visible = useWatch({ control, name: 'visible_in_storefront' }) === true;
  return (
    <Card
      title={t(attributesMessages.cards.properties)}
      control={control}
      fields={PROPERTIES.map((property) => property.name)}
    >
      <ul className="divide-border flex flex-col divide-y">
        {PROPERTIES.map((property) => (
          <PropertyRow
            key={property.name}
            property={property}
            disabled={
              (property.needsVisible === true && !visible) || property.allowed?.(type) === false
            }
            onChanged={(on) => {
              if (property.name !== 'visible_in_storefront' || on) return;
              for (const dependent of PROPERTIES) {
                if (dependent.needsVisible) setValue(dependent.name, false, { shouldDirty: true });
              }
            }}
          />
        ))}
      </ul>
    </Card>
  );
}
