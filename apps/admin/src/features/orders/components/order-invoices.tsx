import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  orderInvoiceDownload,
  orderInvoiceList,
  orderInvoiceRequest,
  orderInvoiceRetry,
  orderInvoiceSend,
  orderInvoiceVoid,
  type DraftOrder,
  type Order,
  type OrderInvoice,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, StatusBadge, Textarea, type StatusTone } from '../../../shared/ui';
import { invoiceMessages as m } from '../lib/invoice-messages';
import { DraftInvoiceDialog, InvoiceCompleteDialog, InvoiceUploadDialog } from './invoice-dialogs';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
  canWrite: boolean;
  /** On the draft page: the draft itself, when the caller may send documents of it (§12.6). */
  draft?: DraftOrder | undefined;
};

const STATUS_TONE: Record<OrderInvoice['status'], StatusTone> = {
  requested: 'info',
  issued: 'ok',
  failed: 'bad',
  voided: 'neutral',
};

/** Credit notes under the invoice they correct (§12.2 Invoices card). */
function ordered(items: readonly OrderInvoice[]): { item: OrderInvoice; nested: boolean }[] {
  const byParent = new Map<string, OrderInvoice[]>();
  const roots: OrderInvoice[] = [];
  for (const item of items) {
    const parent = item.corrects_invoice_id;
    if (parent && items.some((other) => other.id === parent)) {
      byParent.set(parent, [...(byParent.get(parent) ?? []), item]);
    } else roots.push(item);
  }
  return roots.flatMap((root) => [
    { item: root, nested: false },
    ...(byParent.get(root.id) ?? []).map((item) => ({ item, nested: true })),
  ]);
}

/**
 * §12.2 the Invoices card (slice F18.13, dashboard part): invoices, proformas and credit notes of
 * the order with Download, Send, Void, Retry and the editor from each document's
 * `available_actions`, Request invoice from the order's, and a document issued elsewhere. On a
 * draft it sends a proforma or an invoice of it.
 */
export function OrderInvoices({ client, order, canWrite, draft }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const documents = useQuery(
    operationQueryOptions(client, orderInvoiceList, { order_id: order.id, first: 50 }),
  );
  const [dialog, setDialog] = useState<{
    kind: 'send' | 'void' | 'complete';
    item: OrderInvoice;
  } | null>(null);
  const [adding, setAdding] = useState<'upload' | 'draft' | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const items = documents.data?.items ?? [];
  const canRequest =
    order.available_actions.includes('request_invoice') && canWrite && order.status !== 'draft';

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      setDialog(null);
      setAdding(null);
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(false);
    }
  };

  const download = (item: OrderInvoice) => {
    void run(async () => {
      try {
        const { url } = await callOperation(client, orderInvoiceDownload, { id: item.id });
        window.open(url, '_blank', 'noopener');
      } catch (error) {
        // A new file is checked for a few seconds before it can be opened (F09).
        const code = error instanceof ApiRequestError ? error.body?.errors[0]?.code : undefined;
        if (code !== 'ASSET_NOT_DELIVERABLE') throw error;
        setProblem(t(m.preparing));
      }
    });
  };

  const canUpload = canWrite && order.status !== 'draft';
  if (items.length === 0 && !canRequest && !canUpload && !draft) return null;
  const openDialog = (next: 'upload' | 'draft') => {
    setProblem(null);
    setAdding(next);
  };
  const dialogProps = { client, busy, problem, run };

  return (
    <section className="border-border rounded-lg border p-3 text-sm">
      <h2 className="mb-2 font-semibold">{t(m.title)}</h2>
      {items.length === 0 ? <p className="text-muted-fg">{t(m.empty)}</p> : null}
      <ul className="flex flex-col gap-2">
        {ordered(items).map(({ item, nested }) => {
          const actions = new Set(item.available_actions);
          return (
            <li key={item.id} className={nested ? 'border-border ml-3 border-l pl-3' : undefined}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="num font-medium">{item.number ?? t(m.kind[item.kind])}</span>
                <StatusBadge tone={STATUS_TONE[item.status]}>
                  {t(m.status[item.status])}
                </StatusBadge>
              </div>
              <p className="text-muted-fg">
                {t(m.kind[item.kind])}
                {item.issued_on ? ` · ${format.date(item.issued_on)}` : ''}
                {item.total_gross_amount
                  ? ` · ${format.money(item.total_gross_amount, item.currency)}`
                  : ''}
              </p>
              {item.provider === 'internal' ? null : (
                <p className="text-muted-fg">{t(m.provider[item.provider])}</p>
              )}
              {item.status === 'failed' && item.error_message ? (
                <p className="text-bad-fg">{item.error_message}</p>
              ) : null}
              {item.sent_to ? (
                <p className="text-muted-fg">{t(m.sentTo, { email: item.sent_to })}</p>
              ) : null}
              <div className="mt-1 flex flex-wrap gap-2">
                {actions.has('download') ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      download(item);
                    }}
                  >
                    {t(m.download)}
                  </Button>
                ) : null}
                {actions.has('send') && canWrite ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setProblem(null);
                      setText(order.customer_email ?? '');
                      setDialog({ kind: 'send', item });
                    }}
                  >
                    {t(m.send)}
                  </Button>
                ) : null}
                {actions.has('retry') && canWrite ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      void run(() => callOperation(client, orderInvoiceRetry, { id: item.id }));
                    }}
                  >
                    {t(m.retry)}
                  </Button>
                ) : null}
                {actions.has('update') && canWrite ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setProblem(null);
                      setDialog({ kind: 'complete', item });
                    }}
                  >
                    {t(m.complete.action)}
                  </Button>
                ) : null}
                {actions.has('void') && canWrite ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      setProblem(null);
                      setText('');
                      setDialog({ kind: 'void', item });
                    }}
                  >
                    {t(m.void)}
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        {canRequest ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              void run(() =>
                callOperation(client, orderInvoiceRequest, { order_id: order.id, kind: 'invoice' }),
              );
            }}
          >
            {t(m.request)}
          </Button>
        ) : null}
        {canUpload ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              openDialog('upload');
            }}
          >
            {t(m.upload.action)}
          </Button>
        ) : null}
        {draft ? (
          <Button
            size="sm"
            disabled={busy || draft.draft.missing.length > 0}
            onClick={() => {
              openDialog('draft');
            }}
          >
            {t(m.draft.action)}
          </Button>
        ) : null}
      </div>
      {problem && dialog === null && adding === null ? (
        <p role="alert" className="text-bad-fg mt-2">
          {problem}
        </p>
      ) : null}

      {adding === 'upload' ? (
        <InvoiceUploadDialog
          {...dialogProps}
          order={order}
          onClose={() => {
            setAdding(null);
          }}
        />
      ) : null}
      {adding === 'draft' && draft ? (
        <DraftInvoiceDialog
          {...dialogProps}
          draft={draft}
          onClose={() => {
            setAdding(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'complete' ? (
        <InvoiceCompleteDialog
          {...dialogProps}
          invoice={dialog.item}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}

      <Dialog
        open={dialog?.kind === 'send'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.sendTitle, { number: dialog?.item.number ?? '' })}
        footer={
          <Button
            variant="primary"
            disabled={busy || text.trim() === ''}
            onClick={() => {
              const id = dialog?.item.id ?? '';
              void run(() =>
                callOperation(client, orderInvoiceSend, { id, to_email: text.trim() }),
              );
            }}
          >
            {t(m.send)}
          </Button>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.email)}</span>
          <Input
            type="email"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </Dialog>

      <Dialog
        open={dialog?.kind === 'void'}
        onOpenChange={(next) => {
          if (!next) setDialog(null);
        }}
        title={t(m.voidTitle, { number: dialog?.item.number ?? '' })}
        description={t(m.voidBody)}
        footer={
          <Button
            variant="primary"
            disabled={busy || text.trim() === ''}
            onClick={() => {
              const id = dialog?.item.id ?? '';
              void run(() => callOperation(client, orderInvoiceVoid, { id, reason: text.trim() }));
            }}
          >
            {t(m.void)}
          </Button>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.voidReason)}</span>
          <Textarea
            rows={2}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </Dialog>
    </section>
  );
}
