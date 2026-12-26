import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, ErrorPanel, Sheet, StatusBadge } from '../../../shared/ui';
import { revisionsQuery, type Client } from '../api/queries';
import type { LayoutEditor } from '../hooks/use-layout-editor';
import { layoutsMessages as m } from '../lib/messages';

/** The published versions of a layout, newest first, with restore into the draft (F27 §12.3). */
export function RevisionsSheet({
  layoutId,
  client,
  editor,
  canRestore,
  open,
  onOpenChange,
}: {
  layoutId: string;
  client: Client;
  editor: LayoutEditor;
  canRestore: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const format = useFormat();
  const revisions = useInfiniteQuery({ ...revisionsQuery(client, layoutId), enabled: open });
  const rows = revisions.data?.pages.flatMap((page) => page.items) ?? [];
  const [restoring, setRestoring] = useState<{ id: string; number: number } | null>(null);
  const number = restoring?.number ?? 0;
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t(m.revisions.title)}>
      {revisions.isError ? (
        <ErrorPanel error={revisions.error} onRetry={() => void revisions.refetch()} />
      ) : null}
      {revisions.isSuccess && rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.revisions.none)}</p>
      ) : null}
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li
            key={row.id}
            className="border-border flex min-h-14 items-center gap-3 border-b text-sm"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{t(m.revisions.number, { number: row.number })}</span>
              <span className="text-muted-fg text-xs">{format.dateTime(row.published_at)}</span>
            </div>
            {row.current ? <StatusBadge tone="ok">{t(m.revisions.current)}</StatusBadge> : null}
            {canRestore ? (
              <Button
                size="sm"
                aria-label={t(m.revisions.restoreName, { number: row.number })}
                onClick={() => {
                  setRestoring({ id: row.id, number: row.number });
                }}
              >
                {t(m.revisions.restore)}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {revisions.hasNextPage ? (
        <Button
          className="mt-3"
          disabled={revisions.isFetchingNextPage}
          onClick={() => void revisions.fetchNextPage()}
        >
          {t(m.loadMore)}
        </Button>
      ) : null}
      <ConfirmDialog
        open={restoring !== null}
        onOpenChange={(next) => {
          if (!next) setRestoring(null);
        }}
        title={t(m.revisions.restoreTitle, { number })}
        body={t(m.revisions.restoreBody)}
        confirmLabel={t(m.revisions.restore)}
        onConfirm={() => {
          if (!restoring) return;
          onOpenChange(false);
          void editor.restore(restoring);
        }}
      />
    </Sheet>
  );
}
