import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Button, Checkbox, Input, Popover } from '../../../shared/ui';

export type MultiOption = {
  value: string;
  label: string;
  /** Options with the same group are listed under one heading. */
  group?: string;
};

type MultiSelectProps = {
  /** Names the trigger button. */
  label: string;
  value: readonly string[];
  onChange: (value: string[]) => void;
  options: readonly MultiOption[];
  searchLabel: string;
  emptyText: string;
  disabled?: boolean;
  /** Heading text of a group. */
  groupLabel?: (group: string) => string;
  /** Quick actions above the list ("Select all EU"). */
  actions?: ReactNode;
};

/** A searchable multi-select in a popover (checkbox rows, optional group headings). */
export function MultiSelect({
  label,
  value,
  onChange,
  options,
  searchLabel,
  emptyText,
  disabled = false,
  groupLabel,
  actions,
}: MultiSelectProps) {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = options.filter(
    (option) =>
      needle === '' ||
      option.label.toLowerCase().includes(needle) ||
      option.value.toLowerCase().includes(needle),
  );
  const groups = [...new Set(matches.map((option) => option.group ?? ''))];
  const selected = new Set(value);
  const toggle = (code: string, checked: boolean) => {
    onChange(checked ? [...value, code] : value.filter((item) => item !== code));
  };
  return (
    <Popover
      trigger={
        <Button disabled={disabled} aria-label={label}>
          {label}
          <ChevronDown aria-hidden="true" className="text-muted-fg size-4" />
        </Button>
      }
    >
      <div className="flex flex-col gap-2">
        <Input
          type="search"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
        {matches.length === 0 ? <p className="text-muted-fg text-sm">{emptyText}</p> : null}
        <div className="flex max-h-72 flex-col gap-2 overflow-auto">
          {groups.map((group) => (
            <div key={group} className="flex flex-col gap-1">
              {group !== '' && groupLabel ? (
                <h3 className="text-muted-fg text-xs font-medium uppercase">{groupLabel(group)}</h3>
              ) : null}
              {matches
                .filter((option) => (option.group ?? '') === group)
                .map((option) => (
                  <label key={option.value} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={selected.has(option.value)}
                      onCheckedChange={(checked) => {
                        toggle(option.value, checked);
                      }}
                    />
                    {option.label}
                  </label>
                ))}
            </div>
          ))}
        </div>
      </div>
    </Popover>
  );
}
