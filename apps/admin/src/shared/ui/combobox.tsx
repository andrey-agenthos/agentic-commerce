import { ChevronDown } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { cn } from './cn';
import { Input } from './input';

export type ComboboxOption = {
  value: string;
  label: string;
  /** A second line in grey (external reference, SKU). */
  hint?: string | undefined;
  /** Leading visual (a swatch chip). */
  leading?: ReactNode;
  /** A chip after the label ("Archived", "New"). */
  badge?: ReactNode;
  disabled?: boolean;
};

type ComboboxProps = {
  /** Names the combobox and its listbox. */
  label: string;
  options: readonly ComboboxOption[];
  /** The selected values, in selection order. */
  value: readonly string[];
  onChange: (value: string[]) => void;
  multiple?: boolean;
  /** Remote search: the host filters `options` itself; without it the options are filtered locally. */
  onQueryChange?: (query: string) => void;
  /** Label of the trailing "+ Create" row for the typed text; omitted when creation is not allowed. */
  createLabel?: (query: string) => string;
  onCreate?: (query: string) => void;
  /** What a selected value shows when it is not among the options (a value of another page). */
  labelOf?: (value: string) => string;
  emptyLabel: string;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  id?: string;
  onBlur?: () => void;
  /** Rendered after the input (a clear button, a counter). */
  trailing?: ReactNode;
  /** Renders chips of a multiple selection; the host owns their look (drag, remove). */
  chips?: ReactNode;
  'aria-describedby'?: string;
  'aria-invalid'?: true;
};

/**
 * Searchable combobox (shadcn Combobox pattern, ARIA 1.2): focus or ↓ opens the list, typing
 * filters, arrows move, Enter picks, Escape closes. `multiple` adds to the selection and Backspace on
 * an empty input removes the last value. The listbox opens on focus, unlike the async EntityPicker.
 */
export function Combobox({
  label,
  options,
  value,
  onChange,
  multiple = false,
  onQueryChange,
  createLabel,
  onCreate,
  labelOf,
  emptyLabel,
  placeholder,
  disabled = false,
  invalid = false,
  id,
  onBlur,
  trailing,
  chips,
  'aria-describedby': describedBy,
  'aria-invalid': ariaInvalid,
}: ComboboxProps) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = text.trim();
  const lower = query.toLowerCase();
  const selected = new Set(value);
  const visible = options.filter(
    (option) =>
      !(multiple && selected.has(option.value)) &&
      (onQueryChange !== undefined || lower === '' || option.label.toLowerCase().includes(lower)),
  );
  const exact = options.some((option) => option.label.toLowerCase() === lower);
  const canCreate = onCreate !== undefined && createLabel !== undefined && query !== '' && !exact;
  const rows = visible.length + (canCreate ? 1 : 0);
  const activeIndex = Math.min(active, Math.max(rows - 1, 0));
  const single = multiple ? undefined : value[0];
  const singleLabel =
    single === undefined
      ? ''
      : (options.find((option) => option.value === single)?.label ?? labelOf?.(single) ?? single);

  function typeText(next: string) {
    setText(next);
    setOpen(true);
    setActive(0);
    onQueryChange?.(next.trim());
  }

  function choose(index: number) {
    const option = visible[index];
    if (option) {
      if (option.disabled) return;
      onChange(multiple ? [...value, option.value] : [option.value]);
    } else if (canCreate) {
      onCreate(query);
    } else return;
    setText('');
    onQueryChange?.('');
    if (!multiple) setOpen(false);
  }

  return (
    <div className="relative flex flex-col gap-1">
      {chips}
      <div className="relative flex items-center gap-1">
        <Input
          id={id}
          className={multiple || trailing ? undefined : 'pr-8'}
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-describedby={describedBy}
          aria-invalid={invalid || ariaInvalid ? true : undefined}
          aria-activedescendant={
            open && rows > 0 ? `${baseId}-opt-${String(activeIndex)}` : undefined
          }
          autoComplete="off"
          disabled={disabled}
          placeholder={placeholder}
          value={open ? text : multiple ? text : singleLabel}
          onFocus={() => {
            setOpen(true);
          }}
          onBlur={() => {
            setOpen(false);
            setText('');
            onBlur?.();
          }}
          onChange={(event) => {
            typeText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              if (!open) setOpen(true);
              else setActive(Math.min(activeIndex + 1, Math.max(rows - 1, 0)));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive(Math.max(activeIndex - 1, 0));
            } else if (event.key === 'Enter' && open && rows > 0) {
              event.preventDefault();
              choose(activeIndex);
            } else if (event.key === 'Escape' && open) {
              event.stopPropagation();
              setOpen(false);
            } else if (event.key === 'Backspace' && multiple && text === '' && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
        />
        {multiple || trailing ? null : (
          <ChevronDown
            aria-hidden="true"
            className="text-muted-fg pointer-events-none absolute right-2.5 size-4"
          />
        )}
        {trailing}
      </div>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          aria-multiselectable={multiple || undefined}
          className="bg-bg border-border absolute top-full z-50 mt-1 max-h-64 w-full overflow-auto rounded-lg border p-1 shadow-lg"
        >
          {visible.map((option, index) => (
            <li
              key={option.value}
              id={`${baseId}-opt-${String(index)}`}
              role="option"
              aria-selected={selected.has(option.value)}
              aria-disabled={option.disabled || undefined}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm',
                index === activeIndex && 'bg-subtle',
                option.disabled && 'text-muted-fg cursor-not-allowed',
              )}
              // Mouse down, not click: the input's blur would close the list first.
              onMouseDown={(event) => {
                event.preventDefault();
                choose(index);
              }}
            >
              {option.leading}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{option.label}</span>
                {option.hint === undefined ? null : (
                  <span className="text-muted-fg num truncate text-xs">{option.hint}</span>
                )}
              </span>
              {option.badge}
            </li>
          ))}
          {canCreate ? (
            <li
              id={`${baseId}-opt-${String(visible.length)}`}
              role="option"
              aria-selected={false}
              className={cn(
                'cursor-pointer rounded px-2 py-1.5 text-sm',
                activeIndex === visible.length && 'bg-subtle',
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(visible.length);
              }}
            >
              {createLabel(query)}
            </li>
          ) : null}
          {rows === 0 ? (
            <li role="presentation" className="text-muted-fg px-2 py-1.5 text-sm">
              {emptyLabel}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
