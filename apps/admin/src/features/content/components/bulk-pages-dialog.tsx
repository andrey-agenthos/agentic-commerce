import { callOperation } from '@commerce/api-client';
import type { pageBulkDelete, pageBulkPublish, pageBulkUnpublish } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import type { BulkDialogProps } from '../../../shared/list';
import { Button, Dialog } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.pages.bulk;

/** Publish, unpublish or trash the selected pages; the refused ones are named with the reason. */
export function BulkPagesDialog({
  operation,
  action,
  request,
  rows,
  count,
  api,
  onClose,
  onDone,
}: BulkDialogProps & {
  operation: typeof pageBulkPublish | typeof pageBulkUnpublish | typeof pageBulkDelete;
  action: 'publish' | 'unpublish' | 'delete';
}) {
  const t = useT();
  const mutation = useMutation({
    mutationFn: () =>
      callOperation(api, operation, { ids: request.kind === 'ids' ? [...request.ids] : [] }),
  });
  const result = mutation.data;
  const titleOf = (id: string) => {
    const title = rows.find((row) => row.id === id)?.['title'];
    return typeof title === 'string' ? title : id;
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (result) onDone();
        else onClose();
      }}
      title={t(m.titles[action], { count })}
      description={t(m.bodies[action])}
      footer={
        result ? (
          <Button variant="primary" onClick={onDone}>
            {t(m.close)}
          </Button>
        ) : (
          <Button
            variant={action === 'delete' ? 'danger' : 'primary'}
            disabled={mutation.isPending}
            onClick={() => {
              mutation.mutate();
            }}
          >
            {t(m[action])}
          </Button>
        )
      }
    >
      {result ? (
        <div className="flex flex-col gap-2 text-sm">
          <p role="status">{t(m.result, { done: result.done, failed: result.errors.length })}</p>
          {result.errors.length > 0 ? (
            <ul aria-label={t(m.refused)} className="text-bad-fg list-disc pl-5">
              {result.errors.map((error) => (
                <li key={error.id}>
                  {t(m.refusedLine, { title: titleOf(error.id), reason: error.message })}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {mutation.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed)}
        </p>
      ) : null}
    </Dialog>
  );
}
