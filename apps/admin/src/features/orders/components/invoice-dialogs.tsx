import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  draftOrderSendInvoice,
  orderInvoiceUpdate,
  orderInvoiceUpload,
  type DraftOrder,
  type Order,
  type OrderInvoice,
} from '@commerce/contracts';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { AssetPicker, decimalSeparator, parseMoney } from '../../../shared/inputs';
import {
  Button,
  DatePicker,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
} from '../../../shared/ui';
import { invoiceMessages as m } from '../lib/invoice-messages';

type DialogProps = {
  client: ApiClientOptions & { environmentId: string };
  busy: boolean;
  problem: string | null;
  onClose: () => void;
  /** Runs the change; the card shows its problem in the open dialog. */
  run: (action: () => Promise<unknown>) => Promise<void>;
};

/** Where the document is: a private PDF of the media library or a link. */
type Source = { type: 'file' | 'link'; file: { id: string; name: string } | null; link: string };
const NO_SOURCE: Source = { type: 'file', file: null, link: '' };

/** The operation's fields for the chosen source; null while nothing is chosen. */
function sourceInput(source: Source): { asset_id: string } | { external_url: string } | null {
  if (source.type === 'file') return source.file && { asset_id: source.file.id };
  const link = source.link.trim();
  return link === '' ? null : { external_url: link };
}

function SourceFields({
  client,
  value,
  onChange,
}: {
  client: DialogProps['client'];
  value: Source;
  onChange: (value: Source) => void;
}) {
  const t = useT();
  const [picking, setPicking] = useState(false);
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1">{t(m.upload.source)}</legend>
      <RadioGroup
        className="flex-row gap-4"
        value={value.type}
        onValueChange={(type) => {
          onChange({ ...value, type: type === 'link' ? 'link' : 'file' });
        }}
      >
        <label className="flex items-center gap-2">
          <RadioGroupItem value="file" />
          <span>{t(m.upload.sourceFile)}</span>
        </label>
        <label className="flex items-center gap-2">
          <RadioGroupItem value="link" />
          <span>{t(m.upload.sourceLink)}</span>
        </label>
      </RadioGroup>
      {value.type === 'file' ? (
        <div className="flex flex-wrap items-center gap-2">
          {value.file ? <span className="min-w-0 truncate">{value.file.name}</span> : null}
          <Button
            size="sm"
            onClick={() => {
              setPicking(true);
            }}
          >
            {t(value.file ? m.upload.changeFile : m.upload.chooseFile)}
          </Button>
          <AssetPicker
            api={client}
            open={picking}
            onOpenChange={setPicking}
            acceptKinds={['document']}
            acceptMime={['application/pdf']}
            visibility="private"
            onConfirm={([asset]) => {
              if (asset) onChange({ ...value, file: { id: asset.id, name: asset.name } });
            }}
          />
        </div>
      ) : (
        <Input
          type="url"
          aria-label={t(m.upload.link)}
          value={value.link}
          onChange={(event) => {
            onChange({ ...value, link: event.target.value });
          }}
        />
      )}
    </fieldset>
  );
}

function Problem({ text }: { text: string | null }) {
  return text === null ? null : (
    <p role="alert" className="text-bad-fg text-sm">
      {text}
    </p>
  );
}

const today = () => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
};

/** §12.2 Upload invoice: a document issued elsewhere, with its own number (F18.13). */
export function InvoiceUploadDialog({
  client,
  order,
  busy,
  problem,
  onClose,
  run,
}: DialogProps & { order: Order }) {
  const t = useT();
  const format = useFormat();
  const separator = decimalSeparator(format.number(1.1, { minimumFractionDigits: 1 }));
  const [kind, setKind] = useState<OrderInvoice['kind']>('invoice');
  const [number, setNumber] = useState('');
  const [issuedOn, setIssuedOn] = useState(today);
  const [total, setTotal] = useState(order.totals.total.gross.replace('.', separator));
  const [source, setSource] = useState<Source>(NO_SOURCE);
  const file = sourceInput(source);
  const parsed = parseMoney(total, { separator, decimals: 4, allowNegative: true });
  const isReady = number.trim() !== '' && issuedOn !== '' && file !== null && parsed.ok;
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t(m.upload.title)}
      description={t(m.upload.body)}
      footer={
        <Button
          variant="primary"
          disabled={busy || !isReady}
          onClick={() => {
            if (!isReady) return;
            const { canonical } = parsed;
            // A credit note takes back: its total is negative (§5.13).
            const isPositiveCredit = kind === 'credit_note' && !canonical.startsWith('-');
            const amount = isPositiveCredit ? `-${canonical}` : canonical;
            void run(() =>
              callOperation(client, orderInvoiceUpload, {
                order_id: order.id,
                kind,
                number: number.trim(),
                issued_on: issuedOn,
                ...(canonical === '' ? {} : { total_gross_amount: amount }),
                ...file,
              }),
            );
          }}
        >
          {t(m.upload.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <span>{t(m.upload.kind)}</span>
          <Select
            aria-label={t(m.upload.kind)}
            value={kind}
            onValueChange={(next) => {
              setKind(next as OrderInvoice['kind']);
            }}
            options={(['invoice', 'proforma', 'credit_note'] as const).map((value) => ({
              value,
              label: t(m.kind[value]),
            }))}
          />
        </div>
        <label className="flex flex-col gap-1">
          <span>{t(m.upload.number)}</span>
          <Input
            value={number}
            maxLength={64}
            onChange={(event) => {
              setNumber(event.target.value);
            }}
          />
        </label>
        <div className="flex flex-col gap-1">
          <span>{t(m.upload.issuedOn)}</span>
          <DatePicker aria-label={t(m.upload.issuedOn)} value={issuedOn} onChange={setIssuedOn} />
        </div>
        <label className="flex flex-col gap-1">
          <span>{t(m.upload.total)}</span>
          <Input
            inputMode="decimal"
            value={total}
            aria-invalid={!parsed.ok}
            onChange={(event) => {
              setTotal(event.target.value);
            }}
          />
        </label>
        <SourceFields client={client} value={source} onChange={setSource} />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}

/** The editor of `order_invoice.update`: finishes what the invoice app did not. */
export function InvoiceCompleteDialog({
  client,
  invoice,
  busy,
  problem,
  onClose,
  run,
}: DialogProps & { invoice: OrderInvoice }) {
  const t = useT();
  const [number, setNumber] = useState(invoice.number ?? '');
  const [source, setSource] = useState<Source>(NO_SOURCE);
  const file = sourceInput(source);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t(m.complete.title)}
      description={t(m.complete.body)}
      footer={
        <Button
          variant="primary"
          disabled={busy || number.trim() === '' || file === null}
          onClick={() => {
            void run(() =>
              callOperation(client, orderInvoiceUpdate, {
                id: invoice.id,
                status: 'issued',
                number: number.trim(),
                ...file,
              }),
            );
          }}
        >
          {t(m.upload.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span>{t(m.upload.number)}</span>
          <Input
            value={number}
            maxLength={64}
            onChange={(event) => {
              setNumber(event.target.value);
            }}
          />
        </label>
        <SourceFields client={client} value={source} onChange={setSource} />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}

/** §12.6 Send proforma/invoice of a draft (`draft_order.send_invoice`). */
export function DraftInvoiceDialog({
  client,
  draft,
  busy,
  problem,
  onClose,
  run,
}: DialogProps & { draft: DraftOrder }) {
  const t = useT();
  const [kind, setKind] = useState<'proforma' | 'invoice'>('proforma');
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t(m.draft.title, { email: draft.customer_email ?? '' })}
      description={t(m.draft.body)}
      footer={
        <Button
          variant="primary"
          disabled={busy}
          onClick={() => {
            void run(() => callOperation(client, draftOrderSendInvoice, { id: draft.id, kind }));
          }}
        >
          {t(m.draft.submit)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <Select
          aria-label={t(m.upload.kind)}
          value={kind}
          onValueChange={(next) => {
            setKind(next === 'invoice' ? 'invoice' : 'proforma');
          }}
          options={(['proforma', 'invoice'] as const).map((value) => ({
            value,
            label: t(m.kind[value]),
          }))}
        />
        <Problem text={problem} />
      </div>
    </Dialog>
  );
}
