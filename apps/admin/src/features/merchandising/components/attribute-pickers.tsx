import type { ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import { Combobox, type ComboboxOption } from '../../../shared/ui';
import {
  attributeOptionsQuery,
  attributeValueOptionsQuery,
  type AttributeOption,
} from '../api/attribute-queries';
import { listOf } from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';

const m = ruleMessages.builder;
export type RuleClient = ApiClientOptions & { environmentId: string };

type PickerProps = {
  client: RuleClient;
  id?: string;
  label: string;
  /** Slugs, comma-separated when `multiple`: the form keeps what the rule stores. */
  value: string;
  onChange: (value: string) => void;
  multiple?: boolean;
  disabled?: boolean;
};

function Swatch({ hex }: { hex: string }) {
  return (
    <span
      aria-hidden="true"
      className="border-border size-4 shrink-0 rounded-full border"
      style={{ backgroundColor: hex }}
    />
  );
}

/**
 * A combobox over slugs that shows names. What was typed can be used as it is: a rule may compare
 * attributes without a list of values (text), and one that was renamed or is not there yet.
 */
function SlugCombobox({
  id,
  label,
  value,
  onChange,
  multiple = false,
  disabled = false,
  found,
  known,
  onQueryChange,
}: Omit<PickerProps, 'client'> & {
  found: readonly AttributeOption[];
  known: readonly AttributeOption[];
  onQueryChange: (query: string) => void;
}) {
  const t = useT();
  const selected = multiple ? listOf(value) : value === '' ? [] : [value];
  const byId = new Map([...found, ...known].map((option) => [option.slug, option]));
  const nameOf = (slug: string) => byId.get(slug)?.name ?? slug;
  const set = (slugs: readonly string[]) => {
    onChange([...new Set(slugs)].join(', '));
  };
  const chips: ReactNode =
    multiple && selected.length > 0 ? (
      <ul className="flex flex-wrap gap-1">
        {selected.map((slug) => {
          const hex = byId.get(slug)?.hex;
          return (
            <li
              key={slug}
              className="bg-subtle border-border flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
            >
              {hex ? <Swatch hex={hex} /> : null}
              {nameOf(slug)}
              <button
                type="button"
                disabled={disabled}
                aria-label={t(m.removeValue, { name: nameOf(slug) })}
                className="text-muted-fg hover:text-fg"
                onClick={() => {
                  set(selected.filter((entry) => entry !== slug));
                }}
              >
                <X className="size-3" />
              </button>
            </li>
          );
        })}
      </ul>
    ) : null;
  return (
    <Combobox
      {...(id === undefined ? {} : { id })}
      label={label}
      multiple={multiple}
      disabled={disabled}
      value={selected}
      options={found.map((option): ComboboxOption => ({
        value: option.slug,
        label: option.name,
        hint: option.slug,
        leading: option.hex ? <Swatch hex={option.hex} /> : undefined,
      }))}
      labelOf={nameOf}
      chips={chips}
      emptyLabel={t(m.pickerEmpty)}
      createLabel={(query) => t(m.useTyped, { query })}
      onCreate={(query) => {
        set(multiple ? [...selected, query] : [query]);
      }}
      onChange={set}
      onQueryChange={onQueryChange}
    />
  );
}

/** The attributes of the environment, kept as slugs; `numeric` offers number attributes only. */
export function AttributePicker({
  client,
  numeric = false,
  ...props
}: PickerProps & { numeric?: boolean }) {
  const [query, setQuery] = useState('');
  const search = useDebounced(query, 250);
  const slugs = props.multiple ? listOf(props.value) : props.value === '' ? [] : [props.value];
  const found = useQuery(attributeOptionsQuery(client, { search, numeric }));
  const known = useQuery(attributeOptionsQuery(client, { slugs }));
  return (
    <SlugCombobox
      {...props}
      found={found.data ?? []}
      known={known.data ?? []}
      onQueryChange={setQuery}
    />
  );
}

/** The values of one attribute, kept as slugs, with their colours. */
export function AttributeValuePicker({
  client,
  attribute,
  ...props
}: PickerProps & { attribute: string }) {
  const [query, setQuery] = useState('');
  const search = useDebounced(query, 250);
  const slugs = props.multiple ? listOf(props.value) : props.value === '' ? [] : [props.value];
  const found = useQuery(attributeValueOptionsQuery(client, attribute, { search }));
  const known = useQuery(attributeValueOptionsQuery(client, attribute, { slugs }));
  return (
    <SlugCombobox
      {...props}
      found={found.data ?? []}
      known={known.data ?? []}
      onQueryChange={setQuery}
    />
  );
}
