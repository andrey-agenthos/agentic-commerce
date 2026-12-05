import { useState } from 'react';
import { useT } from '../i18n';
import { Popover } from '../ui';
import { defaultColumnKeys, metadataColumn } from './columns';
import type { ListColumn, AnyListDefinition } from './definition';
import { GLYPH_DOWN, GLYPH_UP } from './glyphs';
import { listMessages } from './messages';

type ColumnChooserProps = {
  definition: AnyListDefinition;
  visible: readonly string[];
  onChange: (visible: string[]) => void;
};

const buttonClass = 'border-border rounded border px-3 py-1.5 text-sm';
const inputClass = 'border-border bg-panel w-full rounded border px-2 py-1 text-sm';

/** Searchable checklist of columns: toggle, reorder, reset, add a metadata column (12.5). */
export function ColumnChooser({ definition, visible, onChange }: ColumnChooserProps) {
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
    <Popover
      align="end"
      trigger={
        <button type="button" className={buttonClass}>
          {t(listMessages.columns)}
        </button>
      }
    >
      <div className="flex flex-col gap-2">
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
                  <input
                    type="checkbox"
                    checked={shown}
                    onChange={(event) => {
                      onChange(
                        event.target.checked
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
                      className="hover:bg-subtle rounded px-1.5"
                      aria-label={t(listMessages.moveUp, { column: label(column) })}
                      onClick={() => {
                        move(column.key, -1);
                      }}
                    >
                      {GLYPH_UP}
                    </button>
                    <button
                      type="button"
                      className="hover:bg-subtle rounded px-1.5"
                      aria-label={t(listMessages.moveDown, { column: label(column) })}
                      onClick={() => {
                        move(column.key, 1);
                      }}
                    >
                      {GLYPH_DOWN}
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
            <button type="submit" className={buttonClass}>
              {t(listMessages.addColumn)}
            </button>
          </form>
        ) : null}
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            onChange(defaultColumnKeys(definition));
          }}
        >
          {t(listMessages.resetColumns)}
        </button>
      </div>
    </Popover>
  );
}
