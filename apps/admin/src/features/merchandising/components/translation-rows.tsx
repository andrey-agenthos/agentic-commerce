import { X } from 'lucide-react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Input, Select, StatusBadge } from '../../../shared/ui';
import { placementMessages } from '../lib/placement-messages';

const m = placementMessages.editor.translations;

/** One row per translated language: its texts, "Outdated" and remove, then "Add translation". */
export function TranslationRows<Field extends string>({
  value,
  onChange,
  fields,
  locales,
  outdated,
  empty,
  readOnly = false,
}: {
  value: readonly ({ locale: string } & Record<Field, string>)[];
  onChange: (value: ({ locale: string } & Record<Field, string>)[]) => void;
  fields: readonly { name: Field; label: string; max: number }[];
  /** The languages to translate to, without the default one. */
  locales: readonly string[];
  /** Languages whose default-language text changed since. */
  outdated: ReadonlySet<string>;
  /** Shown while there is no translation. */
  empty: MessageDescriptor;
  readOnly?: boolean;
}) {
  const t = useT();
  type Row = { locale: string } & Record<Field, string>;
  const free = locales.filter((locale) => !value.some((entry) => entry.locale === locale));
  return (
    <div className="flex flex-col gap-2">
      {value.length === 0 ? <p className="text-muted-fg text-sm">{t(empty)}</p> : null}
      {value.map((entry) => (
        <div key={entry.locale} className="flex items-end gap-3">
          <span className="num w-12 pb-2 text-sm">{entry.locale}</span>
          {fields.map((field) => (
            <label key={field.name} className="flex flex-1 flex-col gap-1 text-xs">
              {field.label}
              <Input
                maxLength={field.max}
                disabled={readOnly}
                value={entry[field.name]}
                onChange={(event) => {
                  onChange(
                    value.map((item) =>
                      item.locale === entry.locale
                        ? { ...item, [field.name]: event.target.value }
                        : item,
                    ),
                  );
                }}
              />
            </label>
          ))}
          {outdated.has(entry.locale) ? (
            <StatusBadge tone="warn" className="mb-2">
              {t(m.outdated)}
            </StatusBadge>
          ) : null}
          {readOnly ? null : (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t(m.remove, { locale: entry.locale })}
              onClick={() => {
                onChange(value.filter((item) => item.locale !== entry.locale));
              }}
            >
              <X className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {readOnly || free.length === 0 ? null : (
        <label className="flex w-48 flex-col gap-1 text-xs">
          {t(m.add)}
          <Select
            value=""
            placeholder={t(m.locale)}
            onValueChange={(locale) => {
              if (locale === '') return;
              const texts = Object.fromEntries(fields.map((field) => [field.name, '']));
              onChange([...value, { locale, ...texts } as Row]);
            }}
            options={free.map((locale) => ({ value: locale, label: locale }))}
          />
        </label>
      )}
    </div>
  );
}
