import { callOperation } from '@commerce/api-client';
import type {
  pageBulkArchive,
  pageBulkDelete,
  pageBulkPublish,
  pageBulkUnpublish,
} from '@commerce/contracts';
import { pageBulkSetChannels } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import type { BulkDialogProps } from '../../../shared/list';
import { Button, Checkbox, Dialog } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.pages.bulk;

/** Runs a change of the selected pages; the refused ones are named with the reason. */
function BulkDialog({
  run,
  action,
  ready = true,
  children,
  request,
  rows,
  count,
  onClose,
  onDone,
}: Omit<BulkDialogProps, 'api'> & {
  run: (ids: string[]) => Promise<{
    done: number;
    errors: readonly { id: string; message: string }[];
  }>;
  action: keyof typeof m.titles;
  ready?: boolean;
  children?: ReactNode;
}) {
  const t = useT();
  const mutation = useMutation({
    mutationFn: () => run(request.kind === 'ids' ? [...request.ids] : []),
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
            disabled={mutation.isPending || !ready}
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
      ) : (
        children
      )}
      {mutation.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed)}
        </p>
      ) : null}
    </Dialog>
  );
}

/** Publish, unpublish, archive or trash the selected pages. */
export function BulkPagesDialog({
  operation,
  api,
  ...dialog
}: BulkDialogProps & {
  operation:
    | typeof pageBulkPublish
    | typeof pageBulkUnpublish
    | typeof pageBulkArchive
    | typeof pageBulkDelete;
  action: 'publish' | 'unpublish' | 'archive' | 'delete';
}) {
  return <BulkDialog {...dialog} run={(ids) => callOperation(api, operation, { ids })} />;
}

/** Shows the selected pages in all channels or in the picked ones. */
export function BulkChannelsDialog({
  channels,
  api,
  ...dialog
}: BulkDialogProps & { channels: readonly { id: string; name: string }[] }) {
  const t = useT();
  const [all, setAll] = useState(true);
  const [picked, setPicked] = useState<readonly string[]>([]);
  return (
    <BulkDialog
      {...dialog}
      action="channels"
      ready={all || picked.length > 0}
      run={(ids) =>
        callOperation(api, pageBulkSetChannels, {
          ids,
          ...(all
            ? { channel_visibility: 'all' }
            : { channel_visibility: 'selected', channel_ids: [...picked] }),
        })
      }
    >
      <div className="flex flex-col gap-2 text-sm">
        <label className="flex items-center gap-2">
          <Checkbox checked={all} onCheckedChange={setAll} />
          {t(contentMessages.editor.settings.allChannels)}
        </label>
        {all ? null : (
          <div
            role="group"
            aria-label={t(contentMessages.editor.settings.channels)}
            className="flex flex-col gap-2 pl-6"
          >
            {channels.map((channel) => (
              <label key={channel.id} className="flex items-center gap-2">
                <Checkbox
                  checked={picked.includes(channel.id)}
                  onCheckedChange={(next) => {
                    setPicked((held) =>
                      next ? [...held, channel.id] : held.filter((id) => id !== channel.id),
                    );
                  }}
                />
                {channel.name}
              </label>
            ))}
            {picked.length === 0 ? (
              <p className="text-muted-fg text-xs">{t(m.channelsRequired)}</p>
            ) : null}
          </div>
        )}
      </div>
    </BulkDialog>
  );
}
