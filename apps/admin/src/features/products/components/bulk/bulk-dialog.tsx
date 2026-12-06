import type { CatalogBulkResult } from '../../api/catalog-contracts';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../../shared/i18n';
import type { ListRow } from '../../../../shared/list';
import { Button, Dialog } from '../../../../shared/ui';
import { productMessages as m } from '../../lib/messages';

type BulkDialogProps = {
  title: string;
  description?: string;
  confirmLabel: string;
  destructive?: boolean;
  /** The form is complete enough to run. */
  canRun: boolean;
  run: () => Promise<CatalogBulkResult>;
  /** The selected rows, to name failures. */
  rows: readonly ListRow[];
  onClose: () => void;
  onDone: () => void;
  /** Left of the Cancel button: Preview. */
  extraActions?: ReactNode;
  children?: ReactNode;
};

/**
 * The frame of every bulk action of the product list: the form, then the result "n updated, m
 * failed" with a details list (F07 §12.1 "Bulk results").
 */
export function BulkDialog({
  title,
  description,
  confirmLabel,
  destructive = false,
  canRun,
  run,
  rows,
  onClose,
  onDone,
  extraActions,
  children,
}: BulkDialogProps) {
  const t = useT();
  const [showDetails, setShowDetails] = useState(false);
  const mutation = useMutation({ mutationFn: run });
  const result = mutation.data;
  const failures = result?.results.filter((item) => item.status === 'failed') ?? [];
  const nameOf = (id: string) => {
    const row = rows.find((item) => item.id === id);
    return typeof row?.['name'] === 'string' ? row['name'] : id;
  };

  return (
    <Dialog
      open
      variant="large"
      title={title}
      {...(description ? { description } : {})}
      onOpenChange={(open) => {
        if (open) return;
        if (result) onDone();
        else onClose();
      }}
      footer={
        result ? (
          <Button variant="primary" onClick={onDone}>
            {t(m.bulk.close)}
          </Button>
        ) : (
          <>
            {extraActions}
            <Button onClick={onClose}>{t(m.bulk.cancel)}</Button>
            <Button
              variant={destructive ? 'danger' : 'primary'}
              disabled={!canRun || mutation.isPending}
              onClick={() => {
                mutation.mutate();
              }}
            >
              {mutation.isPending ? t(m.bulk.working) : confirmLabel}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-3 text-sm">
          <p role="status" className="font-medium">
            {t(m.bulk.summary, { ok: result.ok, failed: result.failed })}
          </p>
          {result.bulk_operation ? <p>{t(m.bulk.job)}</p> : null}
          {failures.length > 0 ? (
            <>
              <button
                type="button"
                className="self-start underline"
                aria-expanded={showDetails}
                onClick={() => {
                  setShowDetails(!showDetails);
                }}
              >
                {t(showDetails ? m.bulk.hideDetails : m.bulk.details)}
              </button>
              {showDetails ? (
                <ul aria-label={t(m.bulk.failures)} className="text-bad-fg list-disc pl-5">
                  {failures.map((item) => (
                    <li key={item.id}>
                      {t(m.bulk.failureLine, {
                        name: nameOf(item.id),
                        message: item.error?.message ?? item.error?.code ?? t(m.bulk.unknownError),
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          {children}
          {mutation.isError ? (
            <p role="alert" className="text-bad-fg">
              {mutation.error.message || t(m.bulk.unknownError)}
            </p>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}
