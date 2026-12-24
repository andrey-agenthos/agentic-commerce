import type { ReactNode } from 'react';
import { get, useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../../shared/access';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import {
  AttributeRenderer,
  type EditorContext,
  type RendererAssignment,
} from '../../../attributes';
import type { TypeAttributes } from '../../hooks/use-type-attributes';
import { withDraft, type AttributeDrafts } from '../../lib/attribute-values';
import { editorMessages as m } from '../../lib/editor-messages';

type AttributeFieldsProps = {
  /** The form field with the drafts: `attributes` or `variant.attributes`. */
  name: string;
  assignments: readonly RendererAssignment[];
  groups: TypeAttributes['groups'];
  context: EditorContext;
  /** Title of the card with the attributes that are in no group. */
  title?: string;
  /** Options that tell variants apart come first, in their own card. */
  variantOptions?: boolean;
  /** Keeps the card when the type has no attributes at this level, with this next to the message. */
  empty?: { action: ReactNode };
  /** In the header of the first card ("Add attribute"). */
  action?: ReactNode;
};

/** The F06 attribute renderer as a field of the surrounding form; without attributes only with `empty`. */
export function AttributeFields({
  name,
  assignments,
  groups,
  context,
  title,
  variantOptions = false,
  empty,
  action,
}: AttributeFieldsProps) {
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field, fieldState, formState } = useController({ name, control });
  if (assignments.length === 0 && !empty) return null;
  const values = field.value as AttributeDrafts;
  const held: AttributeDrafts | undefined = get(formState.defaultValues, name);
  const base: AttributeDrafts = held ?? {};
  const error = fieldState.error as
    (Record<string, { message?: string } | undefined> & { message?: unknown }) | undefined;
  const errors = Object.fromEntries(
    assignments.flatMap(({ attribute }) => {
      const message = error?.[attribute.id]?.message;
      return message === undefined ? [] : [[attribute.id, message]];
    }),
  );
  return (
    <>
      {typeof error?.message === 'string' && error.message !== '' ? (
        <p role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          {error.message}
        </p>
      ) : null}
      <AttributeRenderer
        context={context}
        assignments={assignments}
        groups={groups}
        values={values}
        serverErrors={errors}
        readOnly={readOnly}
        variantOptions={variantOptions}
        emptyAction={empty?.action}
        action={action}
        {...(title === undefined ? {} : { title })}
        onChange={(id, draft) => {
          const assignment = assignments.find((row) => row.attribute.id === id);
          if (assignment) field.onChange(withDraft(values, base, assignment, draft));
        }}
      />
    </>
  );
}

/** Shown in place of the editors while the type loads, or when its attributes cannot be read. */
export function AttributesFallback({
  status,
  missing,
}: {
  status: 'pending' | 'unavailable';
  missing: number;
}) {
  const t = useT();
  return (
    <Card title={t(m.cards.attributes)}>
      {status === 'pending' ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.attributes.loading)}
        </p>
      ) : (
        <>
          <p className={missing > 0 ? 'text-warn-fg text-sm' : 'text-ok-fg text-sm'}>
            {t(missing > 0 ? m.attributes.missing : m.attributes.none, { count: missing })}
          </p>
          <p className="text-muted-fg text-xs">{t(m.attributes.unavailable)}</p>
        </>
      )}
    </Card>
  );
}
