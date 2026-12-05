import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { Button, Checkbox, Popover, inputClass } from '../ui';
import { defaultColumnKeys, metadataColumn } from './columns';
import type { ListColumn, AnyListDefinition } from './definition';
import { listMessages } from './messages';

type ColumnChooserProps = {
  definition: AnyListDefinition;
  visible: readonly string[];
  onChange: (visible: string[]) => void;
  /** The popover's button. */
  trigger: ReactNode;
  /** Above the column list (the density switch). */
  header?: ReactNode;
};

/** Searchable checklist of columns: toggle, reorder, reset, add a metadata column (12.5). */
export function ColumnChooser({
  definition,
  visible,
  onChange,
  trigger,
  header,
}: ColumnChooserProps) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [metadataKey, setMetadataKey] = useState('');
  const added = visible.filter(
    (key) =>
      !definition.columns.some((column) => column.key === key) && key.startsWith('metadata.'),
  );
  const all: ListColumn[] = [...definition.columns, ...added.map(metadataColumn)];
  const label = (column: ListColumn) => column.labelText ?? t(column.label);
  // Visible columns first, in their order, then the rest.
  const ordered = [
    ...visible.flatMap((key) => all.filter((column) => column.key === key)),
    ...all.filter((column) => !visible.includes(column.key)),
  ].filter((column) => label(column).toLowerCase().includes(query.trim().toLowerCase()));

  const move = (key: string, offset: -1 | 1) => {
    const index = visible.indexOf(key);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= visible.length) return;
    const next = [...visible];
    [next[index], next[target]] = [next[target] as string, next[index] as string];
    onChange(next);
  };

  return (
    <Popover align="end" trigger={trigger}>
      <div className="flex flex-col gap-2">
        {header}
        <input
          aria-label={t(listMessages.findColumn)}
          className={inputClass}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <ul className="flex flex-col">
          {ordered.map((column) => {
            const shown = visible.includes(column.key);
            return (
              <li key={column.key} className="flex items-center gap-2 py-0.5 text-sm">
                <label className="flex flex-1 items-center gap-2">
                  <Checkbox
                    checked={shown}
                    onCheckedChange={(checked) => {
                      onChange(
                        checked
                          ? [...visible, column.key]
                          : visible.filter((key) => key !== column.key),
                      );
                    }}
                  />
                  {label(column)}
                </label>
                {shown ? (
                  <>
                    <button
                      type="button"
                      className="hover:bg-subtle text-muted-fg rounded px-1.5 py-0.5"
                      aria-label={t(listMessages.moveUp, { column: label(column) })}
                      onClick={() => {
                        move(column.key, -1);
                      }}
                    >
                      <ArrowUp aria-hidden="true" className="size-3.5" />
                    </button>
                    <button
                      type="button"
                      className="hover:bg-subtle text-muted-fg rounded px-1.5 py-0.5"
                      aria-label={t(listMessages.moveDown, { column: label(column) })}
                      onClick={() => {
                        move(column.key, 1);
                      }}
                    >
                      <ArrowDown aria-hidden="true" className="size-3.5" />
                    </button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ul>
        {definition.metadataColumns ? (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const key = metadataKey.trim();
              if (key === '') return;
              const path = `metadata.${key}`;
              if (!visible.includes(path)) onChange([...visible, path]);
              setMetadataKey('');
            }}
          >
            <input
              aria-label={t(listMessages.addMetadataColumn)}
              className={inputClass}
              value={metadataKey}
              onChange={(event) => {
                setMetadataKey(event.target.value);
              }}
            />
            <Button type="submit" size="sm">
              {t(listMessages.addColumn)}
            </Button>
          </form>
        ) : null}
        <Button
          size="sm"
          onClick={() => {
            onChange(defaultColumnKeys(definition));
          }}
        >
          {t(listMessages.resetColumns)}
        </Button>
      </div>
    </Popover>
  );
}
