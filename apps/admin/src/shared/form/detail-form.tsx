import type { PermissionExpression } from '@commerce/contracts';
import { useEffect, useRef, type ReactNode } from 'react';
import { FormProvider, type FieldValues } from 'react-hook-form';
import { EditOnly, WriteScope, useReadOnly } from '../access';
import { useT, type MessageDescriptor } from '../i18n';
import { ConflictDialog } from './conflict-dialog';
import { formMessages } from './messages';
import { SaveBar } from './save-bar';
import { UnsavedChangesDialog, useUnsavedGuard } from './unsaved-guard';
import type { DetailForm, VersionedResource } from './use-detail-form';

type DetailFormProps<V extends FieldValues, R extends VersionedResource> = {
  detail: DetailForm<V, R>;
  /** Without it the page is read-only: no inputs, no save bar (BR-F25-12). */
  writePermission: PermissionExpression;
  mode?: 'edit' | 'create';
  /** The form's `id` when an `EntitySurface` holds it: its footer saves, so there is no save bar. */
  formId?: string;
  /** The entity's name in the conflict title, e.g. "product". */
  entity: string;
  labelOf: (field: string) => MessageDescriptor;
  /** Who changed the resource, and "2 minutes ago". */
  actorOf?: (resource: R) => { name: string; at: string } | null;
  formatWhen?: (iso: string) => string;
  displayValue?: (field: string, value: unknown) => string;
  children: ReactNode;
};

function defaultWhen(iso: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

/**
 * The form frame of a detail or create page (12.8): error summary, view-only banner, unsaved-changes
 * guard, sticky save bar with ⌘S, conflict dialog, and the live region that announces errors.
 */
export function DetailForm<V extends FieldValues, R extends VersionedResource>(
  props: DetailFormProps<V, R>,
) {
  return (
    <WriteScope writePermission={props.writePermission}>
      <DetailFormBody {...props} />
    </WriteScope>
  );
}

function DetailFormBody<V extends FieldValues, R extends VersionedResource>({
  detail,
  mode = 'edit',
  formId,
  entity,
  labelOf,
  actorOf,
  formatWhen = defaultWhen,
  displayValue,
  children,
}: DetailFormProps<V, R>) {
  const t = useT();
  const readOnly = useReadOnly();
  const formRef = useRef<HTMLFormElement>(null);
  const { form, saving, summary, announcement, conflict, mergedFrom } = detail;
  const dirty = form.formState.isDirty;
  const guard = useUnsavedGuard(dirty && !readOnly);
  const errorNames = Object.keys(form.formState.errors);

  // ⌘S / Ctrl+S saves (12.8): a keyboard event on the document is outside React's tree.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        // Over this form a dialog may be open with its own form: only the one in use saves.
        const layer =
          event.target instanceof Element ? event.target.closest('[role=dialog]') : null;
        if (layer && !layer.contains(formRef.current)) return;
        formRef.current?.requestSubmit();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const actor = conflict ? (actorOf?.(conflict.latest) ?? null) : null;
  return (
    <FormProvider {...form}>
      <form
        ref={formRef}
        id={formId}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          void detail.submit(event);
        }}
      >
        {readOnly ? (
          <p role="status" className="bg-info-bg text-info-fg rounded px-3 py-2 text-sm">
            {t(formMessages.viewOnly)}
          </p>
        ) : null}
        {mergedFrom !== null ? (
          <p role="status" className="bg-info-bg text-info-fg rounded px-3 py-2 text-sm">
            {t(formMessages.merged, { actor: mergedFrom === '' ? '—' : mergedFrom })}
          </p>
        ) : null}
        {summary.errors.length > 0 ? (
          <div role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
            <p className="font-medium">{t(formMessages.summaryTitle)}</p>
            <ul className="list-disc pl-5">
              {summary.errors.map((error) => (
                <li key={`${error.code}:${error.message}`}>
                  {error.message ||
                    t(
                      summary.requestId ? formMessages.genericError : formMessages.genericErrorNoId,
                      {
                        code: error.code,
                        id: summary.requestId ?? '',
                      },
                    )}
                </li>
              ))}
            </ul>
            {summary.requestId ? (
              <button
                type="button"
                className="mt-1 underline"
                onClick={() => {
                  void navigator.clipboard.writeText(summary.requestId ?? '');
                }}
              >
                {t(formMessages.copyRequestId)}
              </button>
            ) : null}
          </div>
        ) : null}
        <div role="status" aria-live="polite" className="sr-only">
          {announcement
            ? t(formMessages.announceErrors, {
                count: announcement.count,
                message: announcement.message,
              })
            : ''}
        </div>
        {children}
        {formId === undefined ? (
          <EditOnly>
            <SaveBar
              dirty={dirty}
              saving={saving}
              errorCount={errorNames.length}
              mode={mode}
              onDiscard={detail.discard}
              onJumpToError={() => {
                const first = errorNames[0];
                if (first) form.setFocus(first as never);
              }}
            />
          </EditOnly>
        ) : null}
      </form>
      <UnsavedChangesDialog guard={guard} />
      <ConflictDialog
        conflict={conflict}
        entity={entity}
        actor={actor?.name ?? null}
        when={actor ? formatWhen(actor.at) : ''}
        labelOf={labelOf}
        {...(displayValue ? { display: displayValue } : {})}
        busy={saving}
        onResolve={(choices) => {
          void detail.resolve(choices);
        }}
        onDiscard={detail.discardForLatest}
        onOverwrite={() => {
          void detail.overwrite();
        }}
      />
    </FormProvider>
  );
}
