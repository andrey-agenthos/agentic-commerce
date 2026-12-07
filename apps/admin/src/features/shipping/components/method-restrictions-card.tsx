import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { emptyRule, type RuleValues } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput, MethodSelect } from './method-fields';

type RestrictionsProps = { creating: boolean; excludedCount: number };

/** Card "Restrictions" (F17 §12.4 Conditions): weight, parcel size, postal rules, excluded products. */
export function MethodRestrictionsCard({ creating, excludedCount }: RestrictionsProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name: 'postal_rules', control });
  const rules = field.value as RuleValues[];
  const cell = (label: string, row: number) => t(mm.cell, { field: label, row });
  return (
    <Card
      title={t(mm.restrictions.title)}
      control={control}
      fields={[
        'min_weight_grams',
        'max_weight_grams',
        'max_length_mm',
        'max_width_mm',
        'max_height_mm',
        'postal_rules',
        'exclude_ids',
        'include_ids',
      ]}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MethodInput name="min_weight_grams" label={t(mm.restrictions.minWeight)} />
        <MethodInput name="max_weight_grams" label={t(mm.restrictions.maxWeight)} />
        <MethodInput name="max_length_mm" label={t(mm.restrictions.maxLength)} />
        <MethodInput name="max_width_mm" label={t(mm.restrictions.maxWidth)} />
        <MethodInput name="max_height_mm" label={t(mm.restrictions.maxHeight)} />
      </div>
      <h3 className="text-sm font-medium">{t(mm.restrictions.postalTitle)}</h3>
      {rules.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(mm.restrictions.postalEmpty)}</p>
      ) : null}
      {rules.map((rule, index) => {
        const row = index + 1;
        const at = (name: string) => `postal_rules.${String(index)}.${name}`;
        return (
          <div key={rule.key} className="flex flex-wrap items-start gap-2">
            <MethodInput
              className="w-24"
              name={at('country')}
              label={cell(t(mm.restrictions.country), row)}
            />
            <div className="w-36">
              <MethodSelect
                name={at('inclusion')}
                label={cell(t(mm.restrictions.inclusion), row)}
                hideLabel
                options={[
                  { value: 'include', label: t(mm.restrictions.include) },
                  { value: 'exclude', label: t(mm.restrictions.exclude) },
                ]}
              />
            </div>
            <MethodInput
              className="w-40"
              name={at('pattern')}
              label={cell(t(mm.restrictions.pattern), row)}
            />
            <MethodInput
              className="w-40"
              name={at('note')}
              label={cell(t(mm.restrictions.note), row)}
            />
            {readOnly ? null : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  field.onChange(rules.filter((item) => item.key !== rule.key));
                }}
              >
                {t(mm.restrictions.postalRemove, { row })}
              </Button>
            )}
          </div>
        );
      })}
      {readOnly ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              field.onChange([...rules, emptyRule()]);
            }}
          >
            {t(mm.restrictions.postalAdd)}
          </Button>
        </div>
      )}
      <h3 className="text-sm font-medium">{t(mm.restrictions.excludeHelp)}</h3>
      {creating ? null : (
        <p className="text-muted-fg text-sm">
          {t(mm.restrictions.excludedCount, { count: excludedCount })}
        </p>
      )}
      <MethodInput name="exclude_ids" label={t(mm.restrictions.excludeIds)} multiline />
      {creating ? null : (
        <MethodInput name="include_ids" label={t(mm.restrictions.includeIds)} multiline />
      )}
    </Card>
  );
}
