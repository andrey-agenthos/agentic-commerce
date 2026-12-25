import type { StockTransfer } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { dateInZone } from '../../../shared/inputs';
import { StatusBadge } from '../../../shared/ui';
import { transferMessages as m } from '../lib/transfer-messages';
import { isOverdue } from '../lib/transfer-status';

export function TransferRoute({ source, destination }: { source: string; destination: string }) {
  const t = useT();
  return <span>{t(m.route, { source, destination })}</span>;
}

export function TransferUnits({ transfer }: { transfer: StockTransfer }) {
  const t = useT();
  return (
    <span className="num">
      {t(m.unitsOf, { received: transfer.total_received, total: transfer.total_quantity })}
    </span>
  );
}

/** The expected day; a transfer still on its way after it says so. */
export function TransferArrival({
  transfer,
  now,
  timeZone,
}: {
  transfer: StockTransfer;
  now: number;
  timeZone: string;
}) {
  const t = useT();
  const format = useFormat();
  if (transfer.expected_arrival_on === null) return null;
  const overdue = isOverdue(transfer, dateInZone(new Date(now), timeZone));
  return (
    <span className="inline-flex items-center gap-2">
      {format.date(transfer.expected_arrival_on)}
      {overdue ? <StatusBadge tone="bad">{t(m.overdue)}</StatusBadge> : null}
    </span>
  );
}

export function TransferTracking({ transfer }: { transfer: StockTransfer }) {
  const label = transfer.tracking_number ?? transfer.tracking_url;
  if (label === null) return null;
  return transfer.tracking_url === null ? (
    <span className="num">{label}</span>
  ) : (
    <a
      href={transfer.tracking_url}
      target="_blank"
      rel="noreferrer"
      className="num underline"
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      {label}
    </a>
  );
}
