import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { emptyTranslation, type TranslationValues } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput } from './method-fields';

/** Card "Translations": the shopper-facing name per locale. */
export function MethodTranslationsCard() {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name: 'translations', control });
  const rows = field.value as TranslationValues[];
  return (
    <Card title={t(mm.translations.title)} control={control} fields={['translations']}>
      {rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(mm.translations.empty)}</p>
      ) : null}
      {rows.map((row, index) => (
        <div key={row.key} className="flex flex-wrap items-start gap-2">
          <MethodInput
            className="w-28"
            name={`translations.${String(index)}.locale`}
            label={t(mm.cell, { field: t(mm.translations.locale), row: index + 1 })}
          />
          <MethodInput
            className="w-64"
            name={`translations.${String(index)}.name`}
            label={t(mm.cell, { field: t(mm.translations.name), row: index + 1 })}
          />
          {readOnly ? null : (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                field.onChange(rows.filter((item) => item.key !== row.key));
              }}
            >
              {t(mm.translations.remove, { row: index + 1 })}
            </Button>
          )}
        </div>
      ))}
      {readOnly ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              field.onChange([...rows, emptyTranslation()]);
            }}
          >
            {t(mm.translations.add)}
          </Button>
        </div>
      )}
    </Card>
  );
}
