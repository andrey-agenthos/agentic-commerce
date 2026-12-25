import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  draftOrderApplyVoucher,
  draftOrderDeliveryOptions,
  draftOrderLineRemove,
  draftOrderLinesAdd,
  draftOrderLineUpdate,
  draftOrderRefreshPrices,
  draftOrderRemoveVoucher,
  draftOrderSetDelivery,
  draftOrderUpdate,
  variantList,
  type Address,
  type DraftOrder,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { AddressForm, EntityPicker } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { draftMessages as m } from '../lib/draft-messages';
import {
  CustomerPick,
  DeliveryPrice,
  LineAdjustments,
  OrderManualDiscount,
} from './draft-adjustments';

export type DraftEditor = {
  client: ApiClientOptions & { environmentId: string };
  draft: DraftOrder;
  busy: boolean;
  canWrite: boolean;
  /** `draft_orders:override_price`: staff prices of lines and delivery. */
  canOverridePrice: boolean;
  /** `discounts:apply_manual`: manual discounts of the order and its lines. */
  canDiscount: boolean;
  /** `customers:read`: the customer search. */
  canReadCustomers: boolean;
  /** Runs one draft operation with the current version; resolves false when it failed. */
  change: (action: (version: number) => Promise<DraftOrder>) => Promise<boolean>;
};

type OrderAddress = NonNullable<DraftOrder['shipping_address']>;

const card = 'border-border rounded-lg border p-3 text-sm';
const gross = (draft: DraftOrder, value: { net: string; gross: string }) =>
  draft.display_gross_prices ? value.gross : value.net;

/** §12.6 Products card: add a variant, change quantities, remove lines, refresh prices. */
export function DraftProducts({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const format = useFormat();
  const { client, draft, busy, canWrite, change } = editor;
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const money = (amount: string) => format.money(amount, draft.currency);

  const commitQuantity = (lineId: string, current: number) => {
    const raw = quantities[lineId];
    if (raw === undefined) return;
    const value = Number(raw);
    setQuantities((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => key !== lineId)),
    );
    if (!Number.isInteger(value) || value < 1 || value === current) return;
    void change((version) =>
      callOperation(client, draftOrderLineUpdate, {
        id: draft.id,
        expected_version: version,
        line_id: lineId,
        quantity: value,
      }),
    );
  };

  return (
    <section className="border-border rounded-lg border">
      <div className="border-border flex items-center justify-between gap-2 border-b p-3">
        <h2 className="text-sm font-semibold">{t(m.products.title)}</h2>
        {canWrite && draft.lines.length > 0 ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => {
              void change((version) =>
                callOperation(client, draftOrderRefreshPrices, {
                  id: draft.id,
                  expected_version: version,
                }),
              );
            }}
          >
            {t(m.products.refresh)}
          </Button>
        ) : null}
      </div>
      {canWrite ? (
        <div className="border-border border-b p-3">
          <EntityPicker
            label={t(m.products.add)}
            value={[]}
            queryKey={['draft-variant-picker']}
            disabled={busy}
            search={async (search) => {
              const page = await callOperation(client, variantList, { first: 20, search });
              return page.items.map((item) => ({
                id: item.id,
                label: item.display_name,
                secondary: item.sku ?? undefined,
              }));
            }}
            onChange={(picked) => {
              const variant = picked[0];
              if (!variant) return;
              void change((version) =>
                callOperation(client, draftOrderLinesAdd, {
                  id: draft.id,
                  expected_version: version,
                  lines: [{ variant_id: variant.id, quantity: 1 }],
                }),
              );
            }}
          />
        </div>
      ) : null}
      {draft.lines.length === 0 ? (
        <p className="text-muted-fg p-3 text-sm">{t(m.products.empty)}</p>
      ) : (
        <ul>
          {draft.lines.map((line) => (
            <li
              key={line.id}
              className="border-border flex items-center justify-between gap-4 border-b p-3 text-sm last:border-b-0"
            >
              <div className="min-w-0">
                <p className="font-medium">{line.product_name}</p>
                {line.variant_name ? <p className="text-muted-fg">{line.variant_name}</p> : null}
                {line.sku ? <p className="text-muted-fg num text-xs">{line.sku}</p> : null}
                <LineAdjustments editor={editor} line={line} />
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="num text-muted-fg">{money(gross(draft, line.unit_price))}</span>
                <Input
                  className="w-20"
                  inputMode="numeric"
                  aria-label={t(m.products.quantity, { name: line.product_name })}
                  disabled={!canWrite || busy}
                  value={quantities[line.id] ?? String(line.quantity)}
                  onChange={(event) => {
                    setQuantities({ ...quantities, [line.id]: event.target.value });
                  }}
                  onBlur={() => {
                    commitQuantity(line.id, line.quantity);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commitQuantity(line.id, line.quantity);
                  }}
                />
                <span className="num w-24 text-right">{money(gross(draft, line.total_price))}</span>
                {canWrite ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void change((version) =>
                        callOperation(client, draftOrderLineRemove, {
                          id: draft.id,
                          expected_version: version,
                          line_id: line.id,
                        }),
                      );
                    }}
                  >
                    {t(m.products.remove)}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** §12.6 Customer card: the email the order confirmation goes to. */
export function DraftCustomer({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, change } = editor;
  const [email, setEmail] = useState<string | null>(null);
  const value = email ?? draft.customer_email ?? '';
  const changed = email !== null && email.trim() !== (draft.customer_email ?? '');

  return (
    <section className={card}>
      <h2 className="mb-2 font-semibold">{t(m.customer.title)}</h2>
      <CustomerPick editor={editor} />
      <label className="flex flex-col gap-1">
        <span>{t(m.customer.email)}</span>
        <Input
          type="email"
          disabled={!canWrite || busy}
          value={value}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
      </label>
      {canWrite && changed ? (
        <Button
          className="mt-2"
          size="sm"
          disabled={busy}
          onClick={() => {
            const next = value.trim();
            void change((version) =>
              callOperation(client, draftOrderUpdate, {
                id: draft.id,
                expected_version: version,
                customer_email: next === '' ? null : next,
              }),
            ).then((done) => {
              if (done) setEmail(null);
            });
          }}
        >
          {t(m.customer.save)}
        </Button>
      ) : null}
    </section>
  );
}

export const toForm = (address: OrderAddress | null, country: string): Address =>
  address
    ? { ...address }
    : { country, street_address_1: '', city: '', first_name: '', last_name: '' };

export const toInput = (address: Address) => ({
  first_name: address.first_name ?? null,
  last_name: address.last_name ?? null,
  company_name: address.company_name ?? null,
  street_address_1: address.street_address_1 ?? '',
  street_address_2: address.street_address_2 ?? null,
  city: address.city ?? '',
  city_area: address.city_area ?? null,
  postal_code: address.postal_code ?? null,
  country: address.country,
  country_area: address.country_area ?? null,
  phone: address.phone ?? null,
  vat_id: address.vat_id ?? null,
});

export function AddressLines({ address }: { address: OrderAddress | null }) {
  const t = useT();
  if (!address) return <p className="text-muted-fg">{t(m.address.none)}</p>;
  return (
    <address className="not-italic">
      <p>{[address.first_name, address.last_name].filter(Boolean).join(' ')}</p>
      <p>{address.street_address_1}</p>
      <p>{[address.postal_code, address.city].filter(Boolean).join(' ')}</p>
      <p>{address.country}</p>
    </address>
  );
}

/** §12.6 Addresses card: shipping and billing, edited in the country-aware form; "Same as shipping". */
export function DraftAddresses({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, change } = editor;
  const [editing, setEditing] = useState<'shipping_address' | 'billing_address' | null>(null);
  const [form, setForm] = useState<Address | null>(null);
  const [same, setSame] = useState(false);
  const fallbackCountry = draft.shipping_address?.country ?? draft.billing_address?.country ?? 'BA';

  const open = (field: 'shipping_address' | 'billing_address') => {
    setForm(toForm(draft[field], fallbackCountry));
    setSame(false);
    setEditing(field);
  };

  const save = () => {
    if (!editing || !form) return;
    const shipping = editing === 'shipping_address' ? toInput(form) : undefined;
    const billing =
      editing === 'billing_address'
        ? same && draft.shipping_address
          ? toInput(draft.shipping_address)
          : toInput(form)
        : undefined;
    void change((version) =>
      callOperation(client, draftOrderUpdate, {
        id: draft.id,
        expected_version: version,
        ...(shipping ? { shipping_address: shipping } : {}),
        ...(billing ? { billing_address: billing } : {}),
      }),
    ).then((done) => {
      if (done) setEditing(null);
    });
  };

  return (
    <section className={card}>
      {(['shipping_address', 'billing_address'] as const).map((field) => (
        <div key={field} className="mb-3 last:mb-0">
          <div className="mb-1 flex items-center justify-between">
            <h2 className="font-semibold">
              {t(field === 'shipping_address' ? m.address.shipping : m.address.billing)}
            </h2>
            {canWrite ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`${t(m.address.edit)} ${t(field === 'shipping_address' ? m.address.shipping : m.address.billing)}`}
                onClick={() => {
                  open(field);
                }}
              >
                {t(m.address.edit)}
              </Button>
            ) : null}
          </div>
          <AddressLines address={draft[field]} />
        </div>
      ))}
      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
        title={t(editing === 'billing_address' ? m.address.billing : m.address.shipping)}
        footer={
          <Button variant="primary" disabled={busy} onClick={save}>
            {t(m.address.save)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          {editing === 'billing_address' && draft.shipping_address ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={same} onCheckedChange={setSame} />
              <span>{t(m.address.sameAsShipping)}</span>
            </label>
          ) : null}
          {form && !same ? (
            <AddressForm
              api={client}
              value={form}
              onChange={setForm}
              channelId={draft.channel.id}
            />
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}

/** §12.6 Delivery card: the options F17 offers for the draft's address and lines. */
export function DraftDelivery({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const format = useFormat();
  const { client, draft, busy, canWrite, change } = editor;
  const ready = draft.lines.length > 0 && draft.shipping_address !== null;
  const options = useQuery({
    ...operationQueryOptions(client, draftOrderDeliveryOptions, { id: draft.id }),
    enabled: ready,
    retry: false,
  });
  const { refetch } = options;
  // The options depend on the address and the lines: ask again after every change of the draft.
  useEffect(() => {
    if (ready) void refetch();
  }, [draft.version, ready, refetch]);
  const chosen = draft.delivery.method?.id ?? '';
  const list = options.data?.options ?? [];

  return (
    <section className={card}>
      <h2 className="mb-2 font-semibold">{t(m.delivery.title)}</h2>
      {!ready ? (
        <p className="text-muted-fg">{t(m.missing.shipping_address)}</p>
      ) : list.length === 0 && !options.isPending ? (
        <p className="text-muted-fg">{t(m.delivery.none)}</p>
      ) : (
        <RadioGroup
          value={chosen}
          disabled={!canWrite || busy}
          onValueChange={(value) => {
            void change((version) =>
              callOperation(client, draftOrderSetDelivery, {
                id: draft.id,
                expected_version: version,
                option_id: value,
              }),
            );
          }}
        >
          {list.map((option) => (
            <label key={option.id} className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <RadioGroupItem value={option.id} disabled={!option.is_available} />
                <span className={option.is_available ? undefined : 'text-muted-fg'}>
                  {option.name}
                </span>
              </span>
              <span className="num text-muted-fg">
                {!option.is_available
                  ? t(m.delivery.unavailable)
                  : option.price === null || Number(option.price.amount) === 0
                    ? t(m.delivery.free)
                    : format.money(option.price.amount, option.price.currency)}
              </span>
            </label>
          ))}
        </RadioGroup>
      )}
      <DeliveryPrice editor={editor} />
    </section>
  );
}

const VOUCHER_TONE: Record<'applied' | 'inactive' | 'invalid', StatusTone> = {
  applied: 'ok',
  inactive: 'warn',
  invalid: 'bad',
};

/** §12.6 Discounts card: voucher codes with their state. */
export function DraftDiscounts({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, change } = editor;
  const [code, setCode] = useState('');

  return (
    <section className={card}>
      <h2 className="mb-2 font-semibold">{t(m.discounts.title)}</h2>
      {draft.draft.voucher_codes.length > 0 ? (
        <ul className="mb-2 flex flex-col gap-1">
          {draft.draft.voucher_codes.map((voucher) => (
            <li key={voucher.code} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <span className="num">{voucher.code}</span>
                <StatusBadge tone={VOUCHER_TONE[voucher.status]}>
                  {t(m.discounts.status[voucher.status])}
                </StatusBadge>
              </span>
              {canWrite ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    void change((version) =>
                      callOperation(client, draftOrderRemoveVoucher, {
                        id: draft.id,
                        expected_version: version,
                        code: voucher.code,
                      }),
                    );
                  }}
                >
                  {t(m.discounts.remove, { code: voucher.code })}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canWrite ? (
        <div className="flex items-end gap-2">
          <label className="flex flex-1 flex-col gap-1">
            <span>{t(m.discounts.code)}</span>
            <Input
              value={code}
              onChange={(event) => {
                setCode(event.target.value);
              }}
            />
          </label>
          <Button
            disabled={busy || code.trim() === ''}
            onClick={() => {
              const value = code.trim();
              void change((version) =>
                callOperation(client, draftOrderApplyVoucher, {
                  id: draft.id,
                  expected_version: version,
                  code: value,
                }),
              ).then((done) => {
                if (done) setCode('');
              });
            }}
          >
            {t(m.discounts.apply)}
          </Button>
        </div>
      ) : null}
      <OrderManualDiscount editor={editor} />
    </section>
  );
}

/** §12.6 Summary card: subtotal, discounts, shipping, taxes and total (or the tax error). */
export function DraftSummary({ draft }: { draft: DraftOrder }) {
  const t = useT();
  const format = useFormat();
  const money = (amount: string | number) =>
    format.money(typeof amount === 'number' ? amount.toFixed(2) : amount, draft.currency);
  const totals = draft.totals;
  const discount = Number(totals.order_discount) + Number(totals.line_discount);
  const tax = Number(totals.total.gross) - Number(totals.total.net);
  const rows: [string, string][] = [
    [t(m.summary.subtotal), money(gross(draft, totals.subtotal))],
    ...(discount > 0 ? [[t(m.summary.discount), `−${money(discount)}`] as [string, string]] : []),
    [t(m.summary.shipping), money(gross(draft, totals.shipping))],
    [t(m.summary.tax), money(tax)],
  ];

  return (
    <section className={card}>
      <h2 className="mb-2 font-semibold">{t(m.summary.title)}</h2>
      <dl className="flex flex-col gap-1">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-muted-fg">{label}</dt>
            <dd className="num">{value}</dd>
          </div>
        ))}
        <div className="border-border mt-1 flex justify-between gap-3 border-t pt-1 font-semibold">
          <dt>{t(m.summary.total)}</dt>
          <dd className="num">{money(totals.total.gross)}</dd>
        </div>
      </dl>
      {draft.draft.tax_status === 'error' ? (
        <p role="alert" className="text-bad-fg mt-2">
          {t(m.summary.taxError)}
          {draft.draft.tax_error ? `: ${draft.draft.tax_error}` : ''}
        </p>
      ) : null}
    </section>
  );
}
