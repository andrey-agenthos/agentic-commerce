import type { Country } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { flagOf } from '../lib/flags';
import { shippingMessages as m } from '../lib/messages';
import { quickCodes } from '../lib/zone-form';
import { MultiSelect } from './multi-select';

type CountryPickerProps = {
  countries: readonly Country[];
  value: readonly string[];
  onChange: (codes: string[]) => void;
};

const CONTINENT_ORDER = ['EU', 'AS', 'NA', 'SA', 'AF', 'OC', 'AN'] as const;

/** The searchable country multi-select, grouped by continent, with the EU and Europe quick actions. */
export function CountryPicker({ countries, value, onChange }: CountryPickerProps) {
  const t = useT();
  const options = [...countries]
    .sort(
      (a, b) =>
        CONTINENT_ORDER.indexOf(a.continent) - CONTINENT_ORDER.indexOf(b.continent) ||
        a.name.localeCompare(b.name),
    )
    .map((country) => ({
      value: country.code,
      label: `${flagOf(country.code)} ${country.name}`,
      group: country.continent,
    }));
  const addAll = (codes: readonly string[]) => {
    onChange([...new Set([...value, ...codes])]);
  };
  return (
    <MultiSelect
      label={t(m.picker.label)}
      searchLabel={t(m.picker.search)}
      emptyText={t(m.picker.none)}
      value={value}
      onChange={onChange}
      options={options}
      groupLabel={(group) => t(m.picker.continent[group as keyof typeof m.picker.continent])}
      actions={
        <>
          <Button
            size="sm"
            onClick={() => {
              addAll(quickCodes(countries, 'eu'));
            }}
          >
            {t(m.picker.selectEu)}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              addAll(quickCodes(countries, 'europe'));
            }}
          >
            {t(m.picker.selectEurope)}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onChange([]);
            }}
          >
            {t(m.picker.clear)}
          </Button>
        </>
      }
    />
  );
}
