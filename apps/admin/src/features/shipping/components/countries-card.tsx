import { get, useController, useFormContext, useFormState } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { shippingMessages as m } from '../lib/messages';
import { countryRow, type CountryRowValues } from '../lib/zone-form';
import { useCountries } from '../hooks/use-countries';
import { useEnvironment } from '../hooks/use-environment';
import { CountryMap } from './country-map';
import { CountryPicker } from './country-picker';
import { CountryRow } from './country-row';

/** Card "Countries" (F17 §12.2): picker, map preview and one expandable row per selected country. */
export function CountriesCard() {
  const t = useT();
  const readOnly = useReadOnly();
  const { dashboard } = useEnvironment();
  const { control } = useFormContext();
  const { countries, name } = useCountries();
  const { field } = useController({ name: 'countries', control });
  const { errors } = useFormState({ control });
  const rows = field.value as CountryRowValues[];
  const found: unknown = get(errors, 'countries');
  const message = (found as { message?: unknown } | undefined)?.message;

  const setCodes = (codes: readonly string[]) => {
    const kept = rows.filter((row) => codes.includes(row.country));
    const added = codes.filter((code) => !rows.some((row) => row.country === code));
    field.onChange([...kept, ...added.map(countryRow)]);
  };
  const update = (index: number, row: CountryRowValues) => {
    field.onChange(rows.map((current, at) => (at === index ? row : current)));
  };
  const codes = rows.map((row) => row.country);

  return (
    <Card title={t(m.form.countries)} fields={['countries']} control={control}>
      {readOnly ? null : (
        <div className="flex items-center gap-2">
          <CountryPicker countries={countries} value={codes} onChange={setCodes} />
          <span className="text-muted-fg text-sm">
            {t(m.picker.selected, { count: rows.length })}
          </span>
        </div>
      )}
      {typeof message === 'string' ? (
        <p role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          {message}
        </p>
      ) : null}
      <CountryMap
        countries={countries}
        selected={codes}
        disabled={readOnly}
        onToggle={(code) => {
          setCodes(codes.includes(code) ? codes.filter((item) => item !== code) : [...codes, code]);
        }}
      />
      {rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.picker.empty)}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((row, index) => (
            <CountryRow
              key={row.country}
              index={index}
              row={row}
              country={countries.find((country) => country.code === row.country)}
              name={name(row.country)}
              language={dashboard.i18n.language}
              control={control as never}
              disabled={readOnly}
              onChange={(next) => {
                update(index, next);
              }}
              onRemove={() => {
                setCodes(codes.filter((code) => code !== row.country));
              }}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}
