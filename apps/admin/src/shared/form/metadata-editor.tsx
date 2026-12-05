import { useFieldArray, useController, useWatch, type Control } from 'react-hook-form';
import { useReadOnly } from '../access';
import { useT, type MessageDescriptor } from '../i18n';
import { formMessages } from './messages';
import {
  METADATA_LIMITS,
  appNamespaceOf,
  checkEntries,
  type MetadataEntry,
  type RowProblem,
} from './metadata';

const inputClass = 'border-border bg-panel w-full rounded border px-2 py-1 text-sm';

type RowProps = {
  control: Control;
  name: string;
  index: number;
  problem: RowProblem | null;
  appId: string | undefined;
  readOnly: boolean;
  onRemove: () => void;
};

function Row({ control, name, index, problem, appId, readOnly, onRemove }: RowProps) {
  const t = useT();
  const path = `${name}.${String(index)}`;
  const key = useController({ control, name: `${path}.key` });
  const value = useController({ control, name: `${path}.value` });
  const json = useController({ control, name: `${path}.json` });
  const keyText = String(key.field.value ?? '');
  const namespace = appNamespaceOf(keyText);
  // App-namespaced keys are read-only unless editing as that app (12.10).
  const locked = readOnly || (namespace !== null && namespace !== appId);
  const errorId = `${path}-error`;
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-start gap-2">
        <input
          {...key.field}
          value={keyText}
          disabled={locked}
          aria-label={t(formMessages.metadata.key)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? errorId : undefined}
          className={inputClass}
        />
        {json.field.value === true ? (
          <textarea
            {...value.field}
            value={String(value.field.value ?? '')}
            disabled={locked}
            aria-label={t(formMessages.metadata.value)}
            className={`${inputClass} font-mono`}
            rows={2}
          />
        ) : (
          <input
            {...value.field}
            value={String(value.field.value ?? '')}
            disabled={locked}
            aria-label={t(formMessages.metadata.value)}
            className={inputClass}
          />
        )}
        {namespace ? (
          <span className="bg-subtle rounded px-2 py-1 text-xs whitespace-nowrap">
            {t(formMessages.metadata.appBadge, { app: namespace })}
          </span>
        ) : null}
        <label className="flex items-center gap-1 text-xs whitespace-nowrap">
          <input
            type="checkbox"
            disabled={locked}
            checked={json.field.value === true}
            onChange={(event) => {
              json.field.onChange(event.target.checked);
            }}
          />
          {t(formMessages.metadata.json)}
        </label>
        {locked ? null : (
          <button
            type="button"
            className="border-border rounded border px-2 py-1 text-xs"
            aria-label={t(formMessages.metadata.remove, { key: keyText })}
            onClick={onRemove}
          >
            {t(formMessages.metadata.remove, { key: keyText })}
          </button>
        )}
      </div>
      {problem ? (
        <p id={errorId} role="alert" className="text-bad-fg text-xs">
          {t(formMessages.metadata.problems[problem])}
        </p>
      ) : null}
    </li>
  );
}

type MetadataEditorProps = {
  control: Control;
  /** The form field holding the entries (`MetadataEntry[]`, see `entriesFromObject`). */
  name: string;
  label: MessageDescriptor;
  /** Set when editing as that app: its `app.<id>.…` keys become editable. */
  appId?: string;
};

/**
 * One metadata section (public or private): key/value rows, text or JSON values, live limits.
 * The page puts a card around one or two of these and hides the private one without write access.
 */
export function MetadataEditor({ control, name, label, appId }: MetadataEditorProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const { fields, append, remove } = useFieldArray({ control, name });
  const entries = (useWatch({ control, name }) ?? []) as MetadataEntry[];
  const check = checkEntries(entries);
  const heading = t(label);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium">{heading}</legend>
      <ul className="flex flex-col gap-2">
        {fields.map((field, index) => (
          <Row
            key={field.id}
            control={control}
            name={name}
            index={index}
            problem={check.rows[index] ?? null}
            appId={appId}
            readOnly={readOnly}
            onRemove={() => {
              remove(index);
            }}
          />
        ))}
      </ul>
      <p className="text-muted-fg text-xs">
        {t(formMessages.metadata.counters, {
          keys: check.keyCount,
          max_keys: METADATA_LIMITS.keys,
          bytes: check.totalBytes,
          max_bytes: METADATA_LIMITS.totalBytes,
        })}
      </p>
      {check.tooManyKeys ? (
        <p role="alert" className="text-bad-fg text-xs">
          {t(formMessages.metadata.tooMany)}
        </p>
      ) : null}
      {check.tooLarge ? (
        <p role="alert" className="text-bad-fg text-xs">
          {t(formMessages.metadata.tooLarge)}
        </p>
      ) : null}
      {readOnly ? null : (
        <div>
          <button
            type="button"
            className="border-border rounded border px-3 py-1 text-sm"
            onClick={() => {
              append({ key: '', value: '', json: false });
            }}
          >
            {t(formMessages.metadata.add)}
          </button>
        </div>
      )}
    </fieldset>
  );
}
