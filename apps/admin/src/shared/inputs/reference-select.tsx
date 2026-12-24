import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { countryList, currencyList } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../i18n';
import { Combobox, type ComboboxOption } from '../ui';
import { inputMessages as m } from './messages';

type ReferenceSelectProps = {
  /** Names the field and its list. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  disabled?: boolean;
  onBlur?: () => void;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

function ReferenceSelect({
  options,
  value,
  onChange,
  ...props
}: ReferenceSelectProps & { options: readonly ComboboxOption[] }) {
  const t = useT();
  return (
    <Combobox
      {...props}
      options={options}
      value={value === '' ? [] : [value]}
      onChange={(next) => {
        onChange(next[0] ?? '');
      }}
      emptyLabel={t(m.pickerNoResults)}
    />
  );
}

/** A country by name; the value is its ISO code. */
export function CountrySelect({ api, ...props }: ReferenceSelectProps & { api: ApiClientOptions }) {
  const { data } = useQuery(operationQueryOptions(api, countryList, {}));
  const options = (data?.items ?? [])
    .filter((country) => country.is_active || country.code === props.value)
    .map((country) => ({ value: country.code, label: `${country.name} (${country.code})` }));
  return <ReferenceSelect {...props} options={options} />;
}

/** A currency by name; the value is its ISO code. */
export function CurrencySelect({
  api,
  ...props
}: ReferenceSelectProps & { api: ApiClientOptions }) {
  const { data } = useQuery(operationQueryOptions(api, currencyList, {}));
  const options = (data?.items ?? [])
    .filter((currency) => currency.is_active || currency.code === props.value)
    .map((currency) => ({ value: currency.code, label: `${currency.code} · ${currency.name}` }));
  return <ReferenceSelect {...props} options={options} />;
}

/** Every IANA zone the browser knows, and the current one when it does not. */
export function TimeZoneSelect(props: ReferenceSelectProps) {
  const known = Intl.supportedValuesOf('timeZone');
  const zones = known.includes(props.value) || props.value === '' ? known : [props.value, ...known];
  return (
    <ReferenceSelect
      {...props}
      options={zones.map((zone) => ({ value: zone, label: zone.replaceAll('_', ' ') }))}
    />
  );
}
