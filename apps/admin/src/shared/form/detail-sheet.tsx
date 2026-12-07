import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { Button, Sheet } from '../ui';
import { formMessages } from './messages';

type DetailSheetProps = {
  open: boolean;
  title: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  /** Still fetching; shows a loading line instead of the details. */
  loading?: boolean;
  failed?: boolean;
  /** Shows the Edit button, which opens the edit dialog (F25 §12.8.1). */
  onEdit?: (() => void) | undefined;
  onClose: () => void;
  children: ReactNode;
};

/** The read-only side sheet a row click opens: the details, and an Edit button that opens the form dialog. */
export function DetailSheet({
  open,
  title,
  size = 'md',
  loading = false,
  failed = false,
  onEdit,
  onClose,
  children,
}: DetailSheetProps) {
  const t = useT();
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      size={size}
      footer={
        onEdit ? (
          <Button variant="primary" onClick={onEdit}>
            {t(formMessages.edit)}
          </Button>
        ) : undefined
      }
    >
      {loading || failed ? (
        <p role={failed ? 'alert' : 'status'} className="text-muted-fg text-sm">
          {t(failed ? formMessages.loadFailed : formMessages.loading)}
        </p>
      ) : (
        children
      )}
    </Sheet>
  );
}

/** Label and value pairs of a detail view. */
export function DetailList({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[10rem_1fr] gap-x-4 gap-y-3 text-sm">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-fg">{row.label}</dt>
          <dd className="min-w-0 break-words">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}
