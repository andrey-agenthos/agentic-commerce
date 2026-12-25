import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { returnApprove, returnList, type ReturnListItem } from '@commerce/contracts';
import { useState } from 'react';
import { downloadCsv } from '../../../shared/csv';
import { useFormat, useT } from '../../../shared/i18n';
import type { BulkDialogProps, BulkRequest } from '../../../shared/list';
import { Button, Checkbox, Dialog } from '../../../shared/ui';
import { returnMessages as m } from '../lib/return-messages';
import { returnsCsv } from '../lib/returns-csv';

const PAGE = 100;
/** The export reads this many pages at most (5 000 returns). */
const MAX_PAGES = 50;

/** §12.5 bulk Approve: the requested ones of the selection; the others and refusals are listed. */
export function BulkApproveDialog({ rows, api, onClose, onDone }: BulkDialogProps) {
  const t = useT();
  const items = rows as unknown as readonly ReturnListItem[];
  const eligible = items.filter((item) => item.status === 'requested');
  const [waive, setWaive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string[] | null>(null);
  const skipped = items.length - eligible.length;

  const approve = async () => {
    setBusy(true);
    const failed: string[] = [];
    for (const item of eligible) {
      try {
        await callOperation(api, returnApprove, { id: item.id, waive_fees: waive });
      } catch {
        failed.push(item.number);
      }
    }
    setBusy(false);
    if (failed.length === 0) onDone();
    else setRefused(failed);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (refused === null) onClose();
        else onDone();
      }}
      title={t(m.bulk.approveTitle, { count: eligible.length })}
      footer={
        refused === null ? (
          <Button
            variant="primary"
            disabled={busy || eligible.length === 0}
            onClick={() => void approve()}
          >
            {t(m.actions.approve)}
          </Button>
        ) : (
          <Button variant="primary" onClick={onDone}>
            {t(m.bulk.close)}
          </Button>
        )
      }
    >
      {refused === null ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>{t(m.bulk.approveBody)}</p>
          {skipped > 0 ? (
            <p className="text-muted-fg">{t(m.bulk.skipped, { count: skipped })}</p>
          ) : null}
          <label className="flex items-center gap-2">
            <Checkbox checked={waive} onCheckedChange={setWaive} />
            <span>{t(m.approve.waiveFees)}</span>
          </label>
        </div>
      ) : (
        <p role="alert" className="text-sm">
          {t(m.bulk.refused, { count: refused.length, numbers: refused.join(', ') })}
        </p>
      )}
    </Dialog>
  );
}

/** Every return of the request: the selected ones, or all that match the list's filters. */
async function load(api: ApiClientOptions, request: BulkRequest): Promise<ReturnListItem[]> {
  const input: Record<string, unknown> =
    request.kind === 'ids'
      ? { filter: JSON.stringify({ id: { in: [...request.ids] } }) }
      : {
          ...request.extra,
          ...(request.filter === undefined ? {} : { filter: request.filter }),
        };
  const found: ReturnListItem[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result: {
      items: ReturnListItem[];
      page_info: { end_cursor: string | null; has_next_page: boolean };
    } = await callOperation(api, returnList, {
      ...input,
      first: PAGE,
      ...(after === null ? {} : { after }),
    });
    found.push(...result.items);
    after = result.page_info.end_cursor;
    if (!result.page_info.has_next_page || after === null) break;
  }
  return found;
}

/** §12.5 Export: a CSV file made in the browser, one row per return line. */
export function BulkExportDialog({ request, count, api, onClose, onDone }: BulkDialogProps) {
  const t = useT();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const items = await load(api, request);
      downloadCsv(
        'returns.csv',
        returnsCsv(items, t, (date) => format.dateTime(date)),
      );
      onDone();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.bulk.exportTitle, { count })}
      footer={
        <Button variant="primary" disabled={busy} onClick={() => void run()}>
          {t(m.bulk.export)}
        </Button>
      }
    >
      <p className="text-sm">{t(m.bulk.exportBody)}</p>
      {failed ? (
        <p role="alert" className="text-bad-fg mt-3 text-sm">
          {t(m.bulk.exportFailed)}
        </p>
      ) : null}
    </Dialog>
  );
}
