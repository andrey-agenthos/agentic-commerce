import type { ApiClientOptions } from '@commerce/api-client';
import { ApiRequestError } from '@commerce/api-client';
import { useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import type { InlineEditDef, ListRow } from './definition';
import { listMessages } from './messages';

type InlineCellProps<Row extends ListRow> = {
  edit: InlineEditDef<Row>;
  row: Row;
  rowLabel: string;
  columnLabel: string;
  current: string;
  display: ReactNode;
  api: ApiClientOptions;
  onSaved: () => void;
};

/**
 * Click or Enter to edit; Enter saves through the update operation with `expected_version`, Esc
 * cancels; a rejection stays in the cell as an alert (12.5).
 */
export function InlineCell<Row extends ListRow>({
  edit,
  row,
  rowLabel,
  columnLabel,
  current,
  display,
  api,
  onSaved,
}: InlineCellProps<Row>) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(current);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setPending(true);
    setError(null);
    try {
      await edit.save(row, value, { api });
      setEditing(false);
      onSaved();
    } catch (failure) {
      const reason = failure instanceof ApiRequestError ? failure.message : String(failure);
      setError(t(listMessages.cellSaveFailed, { reason }));
    } finally {
      setPending(false);
    }
  };

  if (!editing) {
    return (
      <button
        type="button"
        className="hover:bg-subtle -mx-1 rounded px-1 text-left"
        aria-label={t(listMessages.editCell, { column: columnLabel, row: rowLabel })}
        onClick={() => {
          setValue(current);
          setError(null);
          setEditing(true);
        }}
      >
        {display}
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <input
        ref={(node) => {
          node?.focus();
        }}
        aria-label={t(listMessages.saveCell, { column: columnLabel })}
        aria-invalid={error ? true : undefined}
        type={edit.kind === 'number' ? 'number' : 'text'}
        disabled={pending}
        value={value}
        className="border-border bg-panel w-full rounded border px-1.5 py-0.5 text-sm"
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void save();
          } else if (event.key === 'Escape') {
            event.stopPropagation();
            setEditing(false);
            setError(null);
          }
        }}
      />
      {error ? (
        <p role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
