import { callOperation } from '@commerce/api-client';
import {
  stockTransferCancel,
  stockTransferClose,
  stockTransferShip,
  type StockTransfer,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  ErrorPanel,
  Sheet,
  StatusBadge,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { transferQuery } from '../api/count-queries';
import { useInventory } from '../hooks/use-inventory';
import { transferProblem } from '../lib/transfer-errors';
import { transferMessages as m } from '../lib/transfer-messages';
import { remainingUnits, TRANSFER_STATUS } from '../lib/transfer-status';
import { TransferTracking } from './transfer-cells';
import { TransferReceiveDialog } from './transfer-receive-dialog';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-fg shrink-0">{label}</dt>
      <dd className="text-right break-words">{children}</dd>
    </div>
  );
}

function CloseDialog({
  transfer,
  busy,
  onClose,
  onConfirm,
}: {
  transfer: StockTransfer;
  busy: boolean;
  onClose: () => void;
  onConfirm: (note: string) => void;
}) {
  const t = useT();
  const id = useId();
  const [note, setNote] = useState('');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.sheet.close)}
      description={t(m.sheet.closeBody, { count: remainingUnits(transfer) })}
      footer={
        <Button
          variant="danger"
          disabled={busy || note.trim() === ''}
          onClick={() => {
            onConfirm(note.trim());
          }}
        >
          {t(m.sheet.close)}
        </Button>
      }
    >
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={id}>{t(m.sheet.closeNote)}</label>
        <Textarea
          id={id}
          rows={2}
          maxLength={2000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </div>
    </Dialog>
  );
}

function Lines({ transfer }: { transfer: StockTransfer }) {
  const t = useT();
  const shipped = transfer.status !== 'draft';
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h2 className="font-semibold">{t(m.form.items)}</h2>
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="text-muted-fg text-left text-xs">
            <tr>
              <th className="py-1 pr-3 font-normal">{t(m.form.item)}</th>
              <th className="py-1 pl-3 text-right font-normal">{t(m.sheet.quantity)}</th>
              {shipped
                ? [m.sheet.received, m.sheet.damaged, m.sheet.lost, m.sheet.remaining].map(
                    (label) => (
                      <th key={label.key} className="py-1 pl-3 text-right font-normal">
                        {t(label)}
                      </th>
                    ),
                  )
                : null}
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {transfer.lines.map((line) => (
              <tr key={line.id} className="align-top">
                <td className="py-2 pr-3">
                  <span className="block">{line.name}</span>
                  <span className="num text-muted-fg text-xs">{line.sku}</span>
                  {line.note ? <span className="text-muted-fg block">{line.note}</span> : null}
                </td>
                <td className="num py-2 pl-3 text-right">{line.quantity}</td>
                {shipped ? (
                  <>
                    <td className="num py-2 pl-3 text-right">{line.quantity_received}</td>
                    <td className="num py-2 pl-3 text-right">{line.quantity_damaged}</td>
                    <td className="num py-2 pl-3 text-right">{line.quantity_lost}</td>
                    <td className="num py-2 pl-3 text-right">{line.quantity_remaining}</td>
                  </>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Details({
  transfer,
  source,
  destination,
}: {
  transfer: StockTransfer;
  source: string;
  destination: string;
}) {
  const t = useT();
  const format = useFormat();
  const status = TRANSFER_STATUS[transfer.status];
  const moments = [
    [m.sheet.created, transfer.created_at],
    [m.sheet.shipped, transfer.shipped_at],
    [m.sheet.received, transfer.received_at],
    [m.sheet.cancelled, transfer.cancelled_at],
  ] as const;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <StatusBadge tone={status.tone}>{t(status.label)}</StatusBadge>
        <span className="font-medium">{t(m.route, { source, destination })}</span>
        {transfer.status === 'draft' ? null : (
          <span className="text-muted-fg num">
            {t(m.sheet.progress, {
              received: transfer.total_received,
              total: transfer.total_quantity,
            })}
          </span>
        )}
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        {moments.map(([label, at]) =>
          at === null ? null : (
            <Fact key={label.key} label={t(label)}>
              {format.dateTime(at)}
            </Fact>
          ),
        )}
        {transfer.expected_arrival_on ? (
          <Fact label={t(m.columns.expected)}>{format.date(transfer.expected_arrival_on)}</Fact>
        ) : null}
        {transfer.carrier ? <Fact label={t(m.form.carrier)}>{transfer.carrier}</Fact> : null}
        {transfer.tracking_number !== null || transfer.tracking_url !== null ? (
          <Fact label={t(m.columns.tracking)}>
            <TransferTracking transfer={transfer} />
          </Fact>
        ) : null}
        {transfer.external_reference ? (
          <Fact label={t(m.form.reference)}>{transfer.external_reference}</Fact>
        ) : null}
        {transfer.note ? <Fact label={t(m.form.note)}>{transfer.note}</Fact> : null}
      </dl>
      <Lines transfer={transfer} />
      {transfer.shipped_at === null ? null : (
        <div>
          <Button asChild>
            <Link
              from="/$orgSlug/$storeSlug/$envSlug/inventory/transfers"
              to="/$orgSlug/$storeSlug/$envSlug/inventory/movements"
              search={{ q: transfer.number }}
            >
              {t(m.sheet.movements)}
            </Link>
          </Button>
        </div>
      )}
    </div>
  );
}

type Step = 'ship' | 'receive' | 'close' | 'cancel';

/** §12.8 the sheet of a transfer: dates, lines with what arrived, and the next step of its status. */
export function TransferSheet({
  id,
  onClose,
  onEdit,
}: {
  id: string;
  onClose: () => void;
  onEdit: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { client, allowed, warehouseName } = useInventory();
  const found = useQuery(transferQuery(client, id));
  const transfer = found.data;
  const [step, setStep] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const canMove = allowed('inventory:transfer');
  const status = transfer?.status;
  const source = transfer ? warehouseName(transfer.source_warehouse_id) : '';
  const destination = transfer ? warehouseName(transfer.destination_warehouse_id) : '';

  const run = async (call: () => Promise<StockTransfer>, done: typeof m.sheet.closed) => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await call();
      show({ message: t(done, { number: saved.number }) });
    } catch (error) {
      setProblem(transferProblem(t, error, t(m.sheet.failed)));
    } finally {
      setStep(null);
      setBusy(false);
      await queryClient.invalidateQueries();
    }
  };
  const button = (name: Step, label: string, primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      disabled={busy}
      onClick={() => {
        setStep(name);
      }}
    >
      {label}
    </Button>
  );

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="lg"
      title={transfer ? t(m.sheet.title, { number: transfer.number }) : t(m.sheet.fallback)}
      {...(canMove && (status === 'draft' || status === 'in_transit')
        ? { footerStart: button('cancel', t(m.sheet.cancel), false) }
        : {})}
      {...(canMove && status !== undefined && status !== 'received' && status !== 'cancelled'
        ? {
            footer: (
              <>
                <Button disabled={busy} onClick={onEdit}>
                  {t(m.sheet.edit)}
                </Button>
                {status === 'draft' ? button('ship', t(m.sheet.ship), true) : null}
                {status === 'partially_received' ? button('close', t(m.sheet.close), false) : null}
                {status === 'draft' ? null : button('receive', t(m.sheet.receive), true)}
              </>
            ),
          }
        : {})}
    >
      {found.isError ? (
        <ErrorPanel
          error={found.error}
          onRetry={() => {
            void found.refetch();
          }}
        />
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg mb-3 text-sm">
          {problem}
        </p>
      ) : null}
      {transfer ? (
        <>
          <Details transfer={transfer} source={source} destination={destination} />
          <ConfirmDialog
            open={step === 'ship'}
            onOpenChange={() => {
              setStep(null);
            }}
            title={t(m.sheet.ship)}
            body={t(m.sheet.shipBody, { count: transfer.total_quantity, source, destination })}
            confirmLabel={t(m.sheet.ship)}
            onConfirm={() => {
              void run(
                () => callOperation(client, stockTransferShip, { id: transfer.id }),
                m.form.shipped,
              );
            }}
          />
          <ConfirmDialog
            open={step === 'cancel'}
            onOpenChange={() => {
              setStep(null);
            }}
            title={t(m.sheet.cancel)}
            body={
              transfer.status === 'draft'
                ? t(m.sheet.cancelDraft)
                : t(m.sheet.cancelShipped, { count: transfer.total_quantity, source })
            }
            confirmLabel={t(m.sheet.cancel)}
            destructive
            onConfirm={() => {
              void run(
                () => callOperation(client, stockTransferCancel, { id: transfer.id }),
                m.sheet.cancelDone,
              );
            }}
          />
          {step === 'close' ? (
            <CloseDialog
              transfer={transfer}
              busy={busy}
              onClose={() => {
                setStep(null);
              }}
              onConfirm={(note) => {
                void run(
                  () => callOperation(client, stockTransferClose, { id: transfer.id, note }),
                  m.sheet.closed,
                );
              }}
            />
          ) : null}
          {step === 'receive' ? (
            <TransferReceiveDialog
              client={client}
              transfer={transfer}
              destination={destination}
              onClose={() => {
                setStep(null);
              }}
            />
          ) : null}
        </>
      ) : null}
    </Sheet>
  );
}
