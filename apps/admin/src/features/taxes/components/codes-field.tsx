import { X } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { Combobox, type ComboboxOption } from '../../../shared/ui';
import { exemptionMessages as m } from '../lib/exemption-messages';

/** Several values of a closed list (countries, regions, tax classes), shown as chips. */
export function CodesField({
  id,
  label,
  hint,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  options: readonly ComboboxOption[];
  value: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const t = useT();
  const nameOf = (code: string) => options.find((option) => option.value === code)?.label ?? code;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <Combobox
        id={id}
        label={label}
        multiple
        options={options}
        value={value}
        onChange={onChange}
        emptyLabel={t(m.form.noMatch)}
        aria-describedby={`${id}-hint`}
        chips={
          value.length === 0 ? null : (
            <ul className="flex flex-wrap gap-1">
              {value.map((code) => (
                <li
                  key={code}
                  className="bg-subtle border-border flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
                >
                  {nameOf(code)}
                  <button
                    type="button"
                    aria-label={t(m.form.remove, { name: nameOf(code) })}
                    className="text-muted-fg hover:text-fg"
                    onClick={() => {
                      onChange(value.filter((entry) => entry !== code));
                    }}
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      />
      <p id={`${id}-hint`} className="text-muted-fg text-xs">
        {hint}
      </p>
    </div>
  );
}
