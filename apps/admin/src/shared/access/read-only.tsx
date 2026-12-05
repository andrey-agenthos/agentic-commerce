import type { PermissionExpression } from '@commerce/contracts';
import { createContext, use, type ReactNode } from 'react';
import { useT } from '../i18n';
import { useAccess } from './access-provider';
import { accessMessages } from './messages';

const ReadOnlyContext = createContext(false);

type WriteScopeProps = { writePermission: PermissionExpression; children: ReactNode };

/**
 * Wraps a form or detail page: without the write permission everything below renders read-only
 * (inputs replaced by text, no save bar), never editable-then-fail (BR-F25-12).
 */
export function WriteScope({ writePermission, children }: WriteScopeProps) {
  const { can } = useAccess();
  return <ReadOnlyContext value={!can(writePermission)}>{children}</ReadOnlyContext>;
}

export function useReadOnly(): boolean {
  return use(ReadOnlyContext);
}

type EditableValueProps = {
  /** What a read-only user sees in place of the input. */
  value: ReactNode;
  /** The input, rendered only when the form is editable. */
  children: ReactNode;
};

export function EditableValue({ value, children }: EditableValueProps) {
  const t = useT();
  const readOnly = useReadOnly();
  if (!readOnly) return children;
  const empty = value === null || value === undefined || value === '';
  return <span>{empty ? t(accessMessages.emptyValue) : value}</span>;
}

/** Renders its children (the save bar, edit actions) only when the form is editable. */
export function EditOnly({ children }: { children: ReactNode }) {
  return useReadOnly() ? null : children;
}
