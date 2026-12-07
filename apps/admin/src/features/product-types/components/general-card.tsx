import { PRODUCT_TYPE_KIND_VALUES, type ProductType } from '@commerce/contracts';
import { useId, useState } from 'react';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card, SelectField, TextField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import {
  ConfirmDialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Switch,
  Tooltip,
} from '../../../shared/ui';
import { productTypesMessages as m } from '../lib/messages';
import { checkTemplate, previewTemplate, type StoreUnits, type TypeValues } from '../lib/type-form';

type GeneralCardProps = {
  type: ProductType;
  taxClasses: readonly { id: string; name: string }[];
  units: StoreUnits;
  /** Option slug → sample value ("color" → "Navy") for the template previews. */
  samples: Readonly<Record<string, string>>;
};

const GENERAL_FIELDS = [
  'name',
  'slug',
  'description',
  'kind',
  'has_variants',
  'is_shipping_required',
  'tax_class_id',
  'weight',
  'length',
  'width',
  'height',
  'track_inventory',
  'variant_name_template',
  'sku_template',
  'external_reference',
];

function KindField({ locked }: { locked: boolean }) {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext<TypeValues>();
  const { field } = useController({ control, name: 'kind' });
  const group = (
    <RadioGroup
      aria-label={t(m.fields.kind)}
      value={field.value}
      disabled={locked || readOnly}
      onValueChange={field.onChange}
      className="grid grid-cols-1 gap-2 sm:grid-cols-2"
    >
      {PRODUCT_TYPE_KIND_VALUES.map((kind) => (
        <div
          key={kind}
          className="border-border has-[[data-state=checked]]:glow-selected flex items-start gap-2 rounded-md border p-2"
        >
          <RadioGroupItem value={kind} aria-label={t(m.kinds[kind])} />
          <span className="flex flex-col">
            <span className="text-sm font-medium">{t(m.kinds[kind])}</span>
            <span className="text-muted-fg text-xs">{t(m.kindHints[kind])}</span>
          </span>
        </div>
      ))}
    </RadioGroup>
  );
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium">{t(m.fields.kind)}</span>
      {locked ? (
        <Tooltip content={t(m.hints.kindLocked)}>
          <div>{group}</div>
        </Tooltip>
      ) : (
        group
      )}
      {locked ? <p className="text-muted-fg text-xs">{t(m.hints.kindLocked)}</p> : null}
    </div>
  );
}

function SwitchRow({
  name,
  label,
  hint,
  disabled,
  onChange,
}: {
  name: 'has_variants' | 'is_shipping_required';
  label: string;
  hint?: string | undefined;
  disabled?: boolean;
  onChange?: (next: boolean, apply: (value: boolean) => void) => void;
}) {
  const id = useId();
  const readOnly = useReadOnly();
  const { control } = useFormContext<TypeValues>();
  const { field } = useController({ control, name });
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-3">
        <Switch
          id={id}
          checked={field.value}
          disabled={disabled === true || readOnly}
          onCheckedChange={(next) => {
            if (onChange) onChange(next, field.onChange);
            else field.onChange(next);
          }}
        />
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
      </div>
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

function NumberInput({ name, label }: { name: keyof TypeValues; label: string }) {
  const readOnly = useReadOnly();
  const { register } = useFormContext<TypeValues>();
  return (
    <Input
      aria-label={label}
      inputMode="decimal"
      className="num"
      disabled={readOnly}
      {...register(name)}
    />
  );
}

function TemplateHint({
  name,
  options,
  allSlugs,
  samples,
  sku,
}: {
  name: 'variant_name_template' | 'sku_template';
  options: readonly string[];
  allSlugs: readonly string[];
  samples: Readonly<Record<string, string>>;
  sku: boolean;
}) {
  const t = useT();
  const { control } = useFormContext<TypeValues>();
  const value = useWatch({ control, name });
  if (value.trim() === '') return null;
  const problem = checkTemplate(value, options, allSlugs, sku);
  if (problem) {
    return (
      <p role="alert" className="text-bad-fg text-xs">
        {problem.kind === 'unknown_token'
          ? t(m.hints.unknownToken, { token: problem.token })
          : t(m.hints.notOption, { slug: problem.slug })}
      </p>
    );
  }
  return (
    <p className="text-muted-fg num text-xs">
      {t(m.hints.preview, { value: previewTemplate(value, samples) })}
    </p>
  );
}

/** Card "General" (F06 §12.6): the scalar fields saved with the sticky save bar. */
export function GeneralCard({ type, taxClasses, units, samples }: GeneralCardProps) {
  const t = useT();
  const { control, setValue } = useFormContext<TypeValues>();
  // The card counts dirty fields on the untyped form (shared/form Card takes `Control`).
  const { control: cardControl } = useFormContext();
  const kind = useWatch({ control, name: 'kind' });
  const taxClass = useWatch({ control, name: 'tax_class_id' });
  const [confirmOff, setConfirmOff] = useState(false);
  const neverShipped = kind === 'digital' || kind === 'service';
  const options = type.variant_attributes
    .filter((entry) => entry.is_variant_selection)
    .map((entry) => entry.attribute.slug);
  const allSlugs = [...type.product_attributes, ...type.variant_attributes].map(
    (entry) => entry.attribute.slug,
  );
  return (
    <Card title={t(m.cards.general)} control={cardControl} fields={GENERAL_FIELDS}>
      <TextField name="name" label={t(m.fields.name)} />
      <TextField name="slug" label={t(m.fields.slug)} mono />
      <TextField name="description" label={t(m.fields.description)} multiline />
      <KindField locked={type.product_count > 0} />
      <SwitchRow
        name="has_variants"
        label={t(m.fields.hasVariants)}
        onChange={(next, apply) => {
          if (!next && type.variant_selection_count > 0) setConfirmOff(true);
          else apply(next);
        }}
      />
      <SwitchRow
        name="is_shipping_required"
        label={t(m.fields.shipping)}
        disabled={neverShipped}
        hint={neverShipped ? t(m.hints.shippingForced) : undefined}
      />
      <SelectField
        name="tax_class_id"
        label={t(m.fields.taxClass)}
        options={[
          { value: '', label: t(m.cells.storeDefault) },
          ...taxClasses.map((entry) => ({ value: entry.id, label: entry.name })),
        ]}
        {...(kind === 'gift_card' && taxClass !== '' ? { hint: t(m.hints.giftCardTax) } : {})}
      />
      <TextField name="weight" label={t(m.fields.weight, { unit: units.weight })} />
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">
          {t(m.fields.dimensions, { unit: units.dimension })}
        </span>
        <div className="grid grid-cols-3 gap-2">
          <NumberInput name="length" label={t(m.fields.length)} />
          <NumberInput name="width" label={t(m.fields.width)} />
          <NumberInput name="height" label={t(m.fields.height)} />
        </div>
      </div>
      <SelectField
        name="track_inventory"
        label={t(m.fields.trackInventory)}
        disabled={kind === 'service'}
        options={[
          { value: '', label: t(m.track.default) },
          { value: 'yes', label: t(m.track.yes) },
          { value: 'no', label: t(m.track.no) },
        ]}
      />
      <div className="flex flex-col gap-1">
        <TextField name="variant_name_template" label={t(m.fields.variantNameTemplate)} mono />
        <TemplateHint
          name="variant_name_template"
          options={options}
          allSlugs={allSlugs}
          samples={samples}
          sku={false}
        />
      </div>
      <div className="flex flex-col gap-1">
        <TextField name="sku_template" label={t(m.fields.skuTemplate)} mono />
        <TemplateHint
          name="sku_template"
          options={options}
          allSlugs={allSlugs}
          samples={samples}
          sku
        />
      </div>
      <TextField name="external_reference" label={t(m.fields.externalReference)} mono />
      <ConfirmDialog
        open={confirmOff}
        onOpenChange={setConfirmOff}
        title={t(m.hasVariantsDialog.title)}
        body={t(m.hasVariantsDialog.body, { count: type.variant_selection_count })}
        confirmLabel={t(m.hasVariantsDialog.confirm)}
        onConfirm={() => {
          setValue('has_variants', false, { shouldDirty: true });
          setConfirmOff(false);
        }}
      />
    </Card>
  );
}
