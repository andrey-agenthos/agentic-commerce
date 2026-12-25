import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { shipmentList, shipmentTrackingRefresh, type Shipment } from '@commerce/contracts';
import { useState } from 'react';
import { downloadCsv } from '../../../shared/csv';
import { useFormat, useT } from '../../../shared/i18n';
import type { BulkDialogProps, BulkRequest } from '../../../shared/list';
import { Button, Dialog } from '../../../shared/ui';
import { shipmentMessages as m } from '../lib/shipment-messages';
import { shipmentsCsv } from '../lib/shipments-csv';

const PAGE = 100;
/** The export reads this many pages at most (5 000 shipments). */
const MAX_PAGES = 50;

/** §12.10 bulk Refresh tracking: the labels of the selection, one by one; refusals are listed. */
export function BulkRefreshTracking({ rows, api, onClose, onDone }: BulkDialogProps) {
  const t = useT();
  const items = rows as unknown as readonly Shipment[];
  const labels = items.filter((item) => item.label_status === 'purchased');
  const skipped = items.length - labels.length;
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string[] | null>(null);

  const refresh = async () => {
    setBusy(true);
    const failed: string[] = [];
    for (const label of labels) {
      try {
        await callOperation(api, shipmentTrackingRefresh, { label_id: label.id });
      } catch {
        failed.push(label.tracking_number ?? label.id);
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
      title={t(m.bulk.refreshTitle, { count: labels.length })}
      footer={
        refused === null ? (
          <Button
            variant="primary"
            disabled={busy || labels.length === 0}
            onClick={() => void refresh()}
          >
            {t(m.bulk.refresh)}
          </Button>
        ) : (
          <Button variant="primary" onClick={onDone}>
            {t(m.bulk.close)}
          </Button>
        )
      }
    >
      {refused === null ? (
        <div className="flex flex-col gap-2 text-sm">
          <p>{t(m.bulk.refreshBody)}</p>
          {skipped > 0 ? (
            <p className="text-muted-fg">{t(m.bulk.skipped, { count: skipped })}</p>
          ) : null}
        </div>
      ) : (
        <p role="alert" className="text-sm">
          {t(m.bulk.refused, { count: refused.length, numbers: refused.join(', ') })}
        </p>
      )}
    </Dialog>
  );
}

/** Every shipment that matches the list's filters. */
async function load(
  api: ApiClientOptions,
  request: Extract<BulkRequest, { kind: 'all_matching' }>,
): Promise<Shipment[]> {
  const found: Shipment[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result: {
      items: Shipment[];
      page_info: { end_cursor: string | null; has_next_page: boolean };
    } = await callOperation(api, shipmentList, {
      first: PAGE,
      ...(request.filter === undefined ? {} : { filter: request.filter }),
      ...(request.search === undefined ? {} : { search: request.search }),
      ...(after === null ? {} : { after }),
    });
    found.push(...result.items);
    after = result.page_info.end_cursor;
    if (!result.page_info.has_next_page || after === null) break;
  }
  return found;
}

/** §12.10 Export: a CSV file made in the browser. */
export function BulkExportShipments({
  request,
  rows,
  count,
  api,
  onClose,
  onDone,
}: BulkDialogProps) {
  const t = useT();
  const format = useFormat();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const items =
        request.kind === 'ids'
          ? (rows as unknown as readonly Shipment[])
          : await load(api, request);
      downloadCsv(
        'shipments.csv',
        shipmentsCsv(items, t, (date) => format.dateTime(date)),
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
