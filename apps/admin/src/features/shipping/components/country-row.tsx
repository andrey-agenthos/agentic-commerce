import type { Country } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { get, useFormState, type Control } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, RadioGroup, RadioGroupItem, StatusBadge } from '../../../shared/ui';
import { subdivisionsQuery } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { flagOf } from '../lib/flags';
import { shippingMessages as m } from '../lib/messages';
import { specificityOfRow, type CountryRowValues, type ZoneScope } from '../lib/zone-form';
import { MultiSelect } from './multi-select';
import { PostalTagInput } from './postal-tag-input';

type CountryRowProps = {
  index: number;
  row: CountryRowValues;
  country: Country | undefined;
  name: string;
  language: string;
  control: Control<never>;
  disabled: boolean;
  onChange: (row: CountryRowValues) => void;
  onRemove: () => void;
};

/** Messages of one pattern list by index, from the form errors (`countries.<i>.<list>.<j>`). */
function listErrors(errors: unknown, index: number, list: string): Record<number, string> {
  const found = get<unknown>(errors, `countries.${String(index)}.${list}`);
  const result: Record<number, string> = {};
  if (typeof found !== 'object' || found === null) return result;
  for (const [key, value] of Object.entries(found)) {
    const message = (value as { message?: unknown } | null)?.message;
    if (typeof message === 'string' && /^\d+$/.test(key)) result[Number(key)] = message;
  }
  return result;
}

/** One selected country: flag, name, specificity badge; expands to Entire country, Regions or Postal codes. */
export function CountryRow({
  index,
  row,
  country,
  name,
  language,
  control,
  disabled,
  onChange,
  onRemove,
}: CountryRowProps) {
  const t = useT();
  const format = useFormat();
  const { api, environmentId } = useEnvironment();
  const { errors } = useFormState({ control });
  const include = listErrors(errors, index, 'postal_include');
  const exclude = listErrors(errors, index, 'postal_exclude');
  const hasError = Object.keys(include).length + Object.keys(exclude).length > 0;
  const [open, setOpen] = useState(row.scope !== 'country');
  const expanded = open || hasError;
  const subdivisions = useQuery({
    ...subdivisionsQuery(api, environmentId, row.country, language),
    enabled: expanded && row.scope === 'regions',
  });
  const regions = (subdivisions.data?.items ?? []).map((region) => ({
    value: region.code,
    label: region.local_name ?? region.name,
  }));
  const specificity = specificityOfRow(row);
  const examples = country?.postal_code_examples ?? [];

  return (
    <li className="border-border bg-bg flex flex-col gap-2 rounded-md border px-3 py-2">
      <div className="flex items-center gap-2">
        <Button
          size="icon"
          variant="ghost"
          aria-expanded={expanded}
          aria-label={t(expanded ? m.row.collapse : m.row.expand, { country: name })}
          onClick={() => {
            setOpen(!expanded);
          }}
        >
          {expanded ? (
            <ChevronDown aria-hidden="true" className="size-4" />
          ) : (
            <ChevronRight aria-hidden="true" className="size-4" />
          )}
        </Button>
        <span aria-hidden="true">{flagOf(row.country)}</span>
        <span className="text-sm font-medium">{name}</span>
        <span className="num text-muted-fg text-xs">{row.country}</span>
        <StatusBadge tone={specificity === 1 ? 'neutral' : 'info'}>
          {t(m.specificity[specificity])}
        </StatusBadge>
        <Button
          className="ml-auto"
          size="sm"
          variant="ghost"
          disabled={disabled}
          onClick={onRemove}
        >
          {t(m.row.remove, { country: name })}
        </Button>
      </div>
      {expanded ? (
        <div className="flex flex-col gap-3 pl-10">
          <RadioGroup
            aria-label={t(m.row.scope, { country: name })}
            value={row.scope}
            disabled={disabled}
            onValueChange={(scope) => {
              onChange({ ...row, scope: scope as ZoneScope });
            }}
          >
            {(['country', 'regions', 'postal'] as const).map((scope) => (
              <label key={scope} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={scope} />
                {t(m.row[scope === 'country' ? 'entire' : scope])}
              </label>
            ))}
          </RadioGroup>
          {row.scope === 'regions' ? (
            <div className="flex flex-col gap-2">
              <MultiSelect
                label={t(m.row.regionsLabel, { country: name })}
                searchLabel={t(m.row.regionsSearch)}
                emptyText={t(m.row.regionsNone)}
                value={row.subdivision_codes}
                options={regions}
                disabled={disabled}
                onChange={(codes) => {
                  onChange({ ...row, subdivision_codes: codes });
                }}
              />
              {row.subdivision_codes.length > 0 ? (
                <p className="text-muted-fg text-xs">
                  {format.list(
                    row.subdivision_codes.map(
                      (code) => regions.find((region) => region.value === code)?.label ?? code,
                    ),
                  )}
                </p>
              ) : null}
            </div>
          ) : null}
          {row.scope === 'postal' ? (
            <div className="flex flex-col gap-3">
              <p className="text-muted-fg text-xs">
                {t(m.row.patternHelp)}
                {examples.length > 0
                  ? ` ${t(m.row.examples, { country: name, examples: examples.join(', ') })}`
                  : ''}
              </p>
              <PostalTagInput
                label={t(m.row.include)}
                addLabel={t(m.row.includeAdd)}
                patterns={row.postal_include}
                errors={include}
                disabled={disabled}
                onChange={(patterns) => {
                  onChange({ ...row, postal_include: patterns });
                }}
              />
              <PostalTagInput
                label={t(m.row.exclude)}
                addLabel={t(m.row.excludeAdd)}
                patterns={row.postal_exclude}
                errors={exclude}
                disabled={disabled}
                onChange={(patterns) => {
                  onChange({ ...row, postal_exclude: patterns });
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
