import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../i18n';
import { cn } from '../ui/cn';
import { Input } from '../ui/input';
import { inputMessages } from './messages';
import { useDebounced } from './use-debounced';

export type PickerOption = {
  id: string;
  label: string;
  /** SKU, email, order number. */
  secondary?: string | undefined;
  thumbnailUrl?: string | undefined;
};

const REMOVE_GLYPH = '×';

type EntityPickerProps = {
  /** The label of the field; it names the combobox. */
  label: string;
  /** Selected options (full objects, so no lookup is needed to show them). */
  value: readonly PickerOption[];
  onChange: (value: PickerOption[]) => void;
  /** The entity list op's `search` (F25 12.11). Receives the debounced text, at least one character. */
  search: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
  /** Cache key of the entity, so two pickers of one entity share results. */
  queryKey: readonly unknown[];
  multiple?: boolean;
  /** Shows "Create …" when the user can create; receives the typed text. */
  onCreate?: (query: string) => void;
  /** Shown in the empty field where no visible label stands above it. */
  placeholder?: string;
  debounceMs?: number;
  disabled?: boolean;
  invalid?: boolean;
};

/**
 * Async combobox (ARIA 1.2 combobox with a listbox popup): arrow keys move, Enter picks, Escape
 * closes; a single pick replaces the value, `multiple` adds chips (F25 12.11).
 */
export function EntityPicker({
  label,
  value,
  onChange,
  search,
  queryKey,
  multiple = false,
  onCreate,
  placeholder,
  debounceMs = 250,
  disabled = false,
  invalid = false,
}: EntityPickerProps) {
  const t = useT();
  const baseId = useId();
  const listId = `${baseId}-list`;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const query = useDebounced(text.trim(), debounceMs);
  const results = useQuery({
    queryKey: [...queryKey, 'search', query],
    queryFn: ({ signal }) => search(query, signal),
    enabled: open && query.length >= 1,
  });
  const selected = new Set(value.map((option) => option.id));
  const options = (results.data ?? []).filter((option) => !selected.has(option.id));
  const canCreate = onCreate !== undefined && query.length >= 1 && text.trim() === query;
  const rows = options.length + (canCreate ? 1 : 0);
  const activeIndex = Math.min(active, Math.max(rows - 1, 0));

  function pick(option: PickerOption) {
    onChange(multiple ? [...value, option] : [option]);
    setText('');
    setOpen(false);
  }

  function choose(index: number) {
    const option = options[index];
    if (option) pick(option);
    else if (canCreate) {
      onCreate(query);
      setText('');
      setOpen(false);
    }
  }

  const single = !multiple ? value[0] : undefined;
  const inputValue = open || single === undefined ? text : single.label;
  const busy = open && query.length >= 1 && results.isFetching;

  return (
    <div className="relative flex flex-col gap-1">
      {multiple && value.length > 0 ? (
        <ul className="flex flex-wrap gap-1">
          {value.map((option) => (
            <li
              key={option.id}
              className="bg-subtle border-border flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
            >
              {option.label}
              <button
                type="button"
                disabled={disabled}
                aria-label={t(inputMessages.pickerRemove, { name: option.label })}
                className="text-muted-fg hover:text-fg"
                onClick={() => {
                  onChange(value.filter((item) => item.id !== option.id));
                }}
              >
                {REMOVE_GLYPH}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <Input
        role="combobox"
        aria-label={label}
        placeholder={placeholder}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-busy={busy}
        aria-invalid={invalid ? true : undefined}
        aria-activedescendant={
          open && rows > 0 ? `${baseId}-opt-${String(activeIndex)}` : undefined
        }
        autoComplete="off"
        disabled={disabled}
        value={inputValue}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setText('');
        }}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            setActive(Math.min(activeIndex + 1, Math.max(rows - 1, 0)));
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
      {open && query.length >= 1 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={label}
          className="bg-bg border-border absolute top-full z-50 mt-1 max-h-64 w-full overflow-auto rounded-lg border p-1 shadow-lg"
        >
          {options.map((option, index) => (
            <li
              key={option.id}
              id={`${baseId}-opt-${String(index)}`}
              role="option"
              aria-selected={index === activeIndex}
              className={cn(
                'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm',
                index === activeIndex && 'bg-subtle',
              )}
              // Mouse down, not click: the input's blur would close the list first.
              onMouseDown={(event) => {
                event.preventDefault();
                pick(option);
              }}
            >
              {option.thumbnailUrl === undefined ? null : (
                <img src={option.thumbnailUrl} alt="" className="size-6 rounded object-cover" />
              )}
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{option.label}</span>
                {option.secondary === undefined ? null : (
                  <span className="text-muted-fg num truncate text-xs">{option.secondary}</span>
                )}
              </span>
            </li>
          ))}
          {canCreate ? (
            <li
              id={`${baseId}-opt-${String(options.length)}`}
              role="option"
              aria-selected={activeIndex === options.length}
              className={cn(
                'cursor-pointer rounded px-2 py-1.5 text-sm',
                activeIndex === options.length && 'bg-subtle',
              )}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(options.length);
              }}
            >
              {t(inputMessages.pickerCreate, { query })}
            </li>
          ) : null}
          {rows === 0 ? (
            <li role="presentation" className="text-muted-fg px-2 py-1.5 text-sm">
              {t(busy ? inputMessages.pickerLoading : inputMessages.pickerNoResults)}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
