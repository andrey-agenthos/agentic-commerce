import { useState } from 'react';
import { useT, type MessageDescriptor } from '../i18n';
import { ConfirmDialog, Dialog } from '../ui';
import { formMessages } from './messages';
import type { ConflictState, VersionedResource } from './use-detail-form';

type ConflictDialogProps<R extends VersionedResource> = {
  conflict: ConflictState<R> | null;
  /** "order", "product": the entity in the title. */
  entity: string;
  actor: string | null;
  /** "2 minutes ago". */
  when: string;
  labelOf: (field: string) => MessageDescriptor;
  /** How a value reads in the table; default JSON. */
  display?: (field: string, value: unknown) => string;
  busy: boolean;
  onResolve: (choices: Record<string, 'mine' | 'theirs'>) => void;
  onDiscard: () => void;
  onOverwrite: () => void;
};

function defaultDisplay(_field: string, value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined ? '' : JSON.stringify(value);
}

/** Per-field Keep mine / Use theirs for the fields both sides changed (12.9). */
export function ConflictDialog<R extends VersionedResource>(props: ConflictDialogProps<R>) {
  // Keyed so the choices of one conflict never leak into the next.
  return props.conflict ? (
    <ConflictBody key={props.conflict.latest.version} {...props} conflict={props.conflict} />
  ) : null;
}

function ConflictBody<R extends VersionedResource>({
  conflict,
  entity,
  actor,
  when,
  labelOf,
  display = defaultDisplay,
  busy,
  onResolve,
  onDiscard,
  onOverwrite,
}: ConflictDialogProps<R> & { conflict: ConflictState<R> }) {
  const t = useT();
  const [choices, setChoices] = useState<Record<string, 'mine' | 'theirs'>>(
    Object.fromEntries(conflict.conflicts.map((field) => [field, 'mine' as const])),
  );
  const [confirming, setConfirming] = useState(false);
  const who = actor ?? t(formMessages.conflict.someone);
  const show = (field: string, value: unknown) => {
    const text = display(field, value);
    return text === '' ? t(formMessages.conflict.empty) : text;
  };
  return (
    <>
      <Dialog
        open
        variant="large"
        onOpenChange={(open) => {
          if (!open) onDiscard();
        }}
        title={t(formMessages.conflict.title, { entity, actor: who, when })}
        footer={
          <>
            <button
              type="button"
              className="border-bad-fg text-bad-fg rounded border px-3 py-1.5 text-sm"
              disabled={busy}
              onClick={() => {
                setConfirming(true);
              }}
            >
              {t(formMessages.conflict.overwrite)}
            </button>
            <button
              type="button"
              className="border-border rounded border px-3 py-1.5 text-sm"
              disabled={busy}
              onClick={onDiscard}
            >
              {t(formMessages.conflict.discardMine)}
            </button>
            <button
              type="button"
              className="bg-accent text-accent-fg rounded px-3 py-1.5 text-sm font-medium"
              disabled={busy}
              onClick={() => {
                onResolve(choices);
              }}
            >
              {t(formMessages.conflict.saveMerged)}
            </button>
          </>
        }
      >
        <table className="w-full text-left text-sm">
          <thead>
            <tr>
              <th scope="col" className="py-1 pr-3">
                {t(formMessages.conflict.field)}
              </th>
              <th scope="col" className="py-1 pr-3">
                {t(formMessages.conflict.mine)}
              </th>
              <th scope="col" className="py-1">
                {t(formMessages.conflict.theirs)}
              </th>
            </tr>
          </thead>
          <tbody>
            {conflict.conflicts.map((field, index) => {
              const label = t(labelOf(field));
              return (
                <tr key={field} className="border-border border-t align-top">
                  <th scope="row" className="py-2 pr-3 font-medium">
                    {label}
                  </th>
                  <td className="py-2 pr-3">
                    <label className="flex items-start gap-2">
                      <input
                        type="radio"
                        name={`conflict-${field}`}
                        // Focus starts on the first conflicting field (12.9).
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: dialog focus management
                        autoFocus={index === 0}
                        checked={choices[field] === 'mine'}
                        aria-label={t(formMessages.conflict.keepMine, { field: label })}
                        onChange={() => {
                          setChoices({ ...choices, [field]: 'mine' });
                        }}
                      />
                      <span>{show(field, conflict.mine[field])}</span>
                    </label>
                  </td>
                  <td className="py-2">
                    <label className="flex items-start gap-2">
                      <input
                        type="radio"
                        name={`conflict-${field}`}
                        checked={choices[field] === 'theirs'}
                        aria-label={t(formMessages.conflict.useTheirs, { field: label })}
                        onChange={() => {
                          setChoices({ ...choices, [field]: 'theirs' });
                        }}
                      />
                      <span>{show(field, conflict.theirs[field])}</span>
                    </label>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Dialog>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        destructive
        title={t(formMessages.conflict.overwriteTitle)}
        body={t(formMessages.conflict.overwriteBody, { actor: who })}
        confirmLabel={t(formMessages.conflict.overwrite)}
        onConfirm={onOverwrite}
      />
    </>
  );
}
