import type { ComparisonOp, Scalar } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../i18n';
import { Popover } from '../ui';
import type { FilterFieldDef } from './definition';
import { chipText, opMessage } from './filter-chips';
import type { FilterChip } from './list-state';
import { GLYPH_CLOSE } from './glyphs';
import { listMessages } from './messages';

const inputClass = 'border-border bg-panel w-full rounded border px-2 py-1 text-sm';
const buttonClass = 'border-border rounded border px-3 py-1.5 text-sm';
const primaryClass = 'bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium';

type EditorProps = {
  field: FilterFieldDef;
  initial: FilterChip | undefined;
  onApply: (chip: FilterChip) => void;
};

function asArray(value: Scalar | Scalar[] | undefined): Scalar[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function MultiSelectEditor({ field, initial, onApply }: EditorProps) {
  const t = useT();
  const [picked, setPicked] = useState<string[]>(asArray(initial?.value).map(String));
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (picked.length > 0) onApply({ field: field.key, op: 'in', value: picked });
      }}
    >
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-medium">{t(field.label)}</legend>
        {(field.options ?? []).map((option) => (
          <label key={option.value} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={picked.includes(option.value)}
              onChange={(event) => {
                setPicked(
                  event.target.checked
                    ? [...picked, option.value]
                    : picked.filter((value) => value !== option.value),
                );
              }}
            />
            {t(option.label)}
          </label>
        ))}
      </fieldset>
      <button type="submit" className={primaryClass} disabled={picked.length === 0}>
        {t(listMessages.applyFilter)}
      </button>
    </form>
  );
}

function TextEditor({
  field,
  initial,
  onApply,
  entity = false,
}: EditorProps & { entity?: boolean }) {
  const t = useT();
  const ops: readonly ComparisonOp[] = entity ? ['in'] : (field.ops ?? ['contains', 'eq']);
  const [op, setOp] = useState<ComparisonOp>(initial?.op ?? ops[0] ?? 'contains');
  const [text, setText] = useState(asArray(initial?.value).join(', '));
  const trimmed = text.trim();
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed === '') return;
        const ids = trimmed
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean);
        onApply({ field: field.key, op, value: op === 'in' || op === 'nin' ? ids : trimmed });
      }}
    >
      {ops.length > 1 ? (
        <label className="flex flex-col gap-1 text-sm">
          {t(listMessages.operator)}
          <select
            className={inputClass}
            value={op}
            onChange={(event) => {
              setOp(event.target.value as ComparisonOp);
            }}
          >
            {ops.map((item) => (
              <option key={item} value={item}>
                {t(opMessage(item))}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        {t(field.label)}
        <input
          className={inputClass}
          value={text}
          {...(entity ? { placeholder: t(listMessages.idsHint) } : {})}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
      <button type="submit" className={primaryClass} disabled={trimmed === ''}>
        {t(listMessages.applyFilter)}
      </button>
    </form>
  );
}

function BooleanEditor({ field, initial, onApply }: EditorProps) {
  const t = useT();
  const [value, setValue] = useState(initial?.value === false ? 'false' : 'true');
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onApply({ field: field.key, op: 'eq', value: value === 'true' });
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(field.label)}
        <select
          className={inputClass}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        >
          <option value="true">{t(listMessages.yes)}</option>
          <option value="false">{t(listMessages.no)}</option>
        </select>
      </label>
      <button type="submit" className={primaryClass}>
        {t(listMessages.applyFilter)}
      </button>
    </form>
  );
}

/** A range as `between` when both ends are set, else `gte` / `lte`. */
function rangeChip(
  field: string,
  from: Scalar | undefined,
  to: Scalar | undefined,
): FilterChip | null {
  if (from !== undefined && to !== undefined) return { field, op: 'between', value: [from, to] };
  if (from !== undefined) return { field, op: 'gte', value: from };
  if (to !== undefined) return { field, op: 'lte', value: to };
  return null;
}

function bounds(initial: FilterChip | undefined): [string, string] {
  if (!initial) return ['', ''];
  if (initial.op === 'between' && Array.isArray(initial.value)) {
    return [String(initial.value[0] ?? ''), String(initial.value[1] ?? '')];
  }
  if (initial.op === 'gte') return [String(initial.value), ''];
  if (initial.op === 'lte') return ['', String(initial.value)];
  return ['', ''];
}

function NumberRangeEditor({ field, initial, onApply }: EditorProps) {
  const t = useT();
  const [start, end] = bounds(initial);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(end);
  const chip = rangeChip(
    field.key,
    from === '' ? undefined : Number(from),
    to === '' ? undefined : Number(to),
  );
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (chip) onApply(chip);
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        {t(listMessages.min)}
        <input
          type="number"
          className={inputClass}
          value={from}
          onChange={(event) => {
            setFrom(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(listMessages.max)}
        <input
          type="number"
          className={inputClass}
          value={to}
          onChange={(event) => {
            setTo(event.target.value);
          }}
        />
      </label>
      <button type="submit" className={primaryClass} disabled={!chip}>
        {t(listMessages.applyFilter)}
      </button>
    </form>
  );
}

const DAY_MS = 86_400_000;

function DateRangeEditor({ field, initial, onApply }: EditorProps) {
  const t = useT();
  const [start, end] = bounds(initial);
  const [from, setFrom] = useState(start.slice(0, 10));
  const [to, setTo] = useState(end.slice(0, 10));
  const chip = rangeChip(
    field.key,
    from === '' ? undefined : `${from}T00:00:00.000Z`,
    to === '' ? undefined : `${to}T23:59:59.999Z`,
  );
  const preset = (days: number) => {
    const now = Date.now();
    onApply({
      field: field.key,
      op: 'between',
      value: [new Date(now - days * DAY_MS).toISOString(), new Date(now).toISOString()],
    });
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (chip) onApply(chip);
      }}
    >
      <div className="flex gap-2">
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            preset(7);
          }}
        >
          {t(listMessages.last7Days)}
        </button>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            preset(30);
          }}
        >
          {t(listMessages.last30Days)}
        </button>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t(listMessages.from)}
        <input
          type="date"
          className={inputClass}
          value={from}
          onChange={(event) => {
            setFrom(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        {t(listMessages.to)}
        <input
          type="date"
          className={inputClass}
          value={to}
          onChange={(event) => {
            setTo(event.target.value);
          }}
        />
      </label>
      <button type="submit" className={primaryClass} disabled={!chip}>
        {t(listMessages.applyFilter)}
      </button>
    </form>
  );
}

function FieldEditor(props: EditorProps) {
  switch (props.field.editor) {
    case 'multi_select':
      return <MultiSelectEditor {...props} />;
    case 'boolean':
      return <BooleanEditor {...props} />;
    case 'number_range':
      return <NumberRangeEditor {...props} />;
    case 'date_range':
      return <DateRangeEditor {...props} />;
    case 'entity_picker':
      // F25.7 replaces this with the async entity picker; ids typed by hand until then.
      return <TextEditor {...props} entity />;
    case 'text':
      return <TextEditor {...props} />;
  }
}

type AddFilterProps = {
  fields: readonly FilterFieldDef[];
  onApply: (chip: FilterChip) => void;
};

/** "Add filter": a searchable field list, then the field's editor (12.6). */
export function AddFilter({ fields, onApply }: AddFilterProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<FilterFieldDef | null>(null);
  const matches = fields.filter((field) =>
    t(field.label).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setPicked(null);
          setQuery('');
        }
      }}
      trigger={
        <button type="button" className={buttonClass}>
          {t(listMessages.filter)}
        </button>
      }
    >
      {picked ? (
        <FieldEditor
          field={picked}
          initial={undefined}
          onApply={(chip) => {
            onApply(chip);
            setOpen(false);
          }}
        />
      ) : (
        <div className="flex flex-col gap-2">
          <input
            aria-label={t(listMessages.findField)}
            className={inputClass}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
            }}
          />
          {matches.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(listMessages.noFieldMatches)}</p>
          ) : (
            <ul className="flex flex-col">
              {matches.map((field) => (
                <li key={field.key}>
                  <button
                    type="button"
                    className="hover:bg-subtle w-full rounded px-2 py-1.5 text-left text-sm"
                    onClick={() => {
                      setPicked(field);
                    }}
                  >
                    {t(field.label)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Popover>
  );
}

type ChipProps = {
  chip: FilterChip;
  fields: readonly FilterFieldDef[];
  onChange: (chip: FilterChip) => void;
  onRemove: () => void;
  /** A restricted user cannot remove the channel chip (BR-F25-04); filter chips always can. */
};

/** One active filter: click to edit, ✕ to remove (12.5). */
export function FilterChipView({ chip, fields, onChange, onRemove }: ChipProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const field = fields.find((item) => item.key === chip.field);
  const text = chipText(chip, fields, t);
  return (
    <li className="bg-subtle flex items-center rounded-full text-sm">
      {field ? (
        <Popover
          open={open}
          onOpenChange={setOpen}
          trigger={
            <button
              type="button"
              aria-label={t(listMessages.editFilter, { filter: text })}
              className="rounded-l-full py-1 pl-3 pr-1"
            >
              {text}
            </button>
          }
        >
          <FieldEditor
            field={field}
            initial={chip}
            onApply={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </Popover>
      ) : (
        <span className="py-1 pl-3 pr-1">{text}</span>
      )}
      <button
        type="button"
        aria-label={t(listMessages.removeFilter, { filter: text })}
        className="hover:bg-border rounded-full px-2 py-1"
        onClick={onRemove}
      >
        {GLYPH_CLOSE}
      </button>
    </li>
  );
}
