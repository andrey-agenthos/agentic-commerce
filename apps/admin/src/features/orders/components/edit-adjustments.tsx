import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  orderEditDeliveryOptions,
  type Address,
  type Order,
  type OrderEditOperation,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { AddressForm } from '../../../shared/inputs';
import { Button, Dialog, Input } from '../../../shared/ui';
import { draftMessages as dm } from '../lib/draft-messages';
import { editMessages as m } from '../lib/edit-messages';
import { DeliveryOptions, deliveryOf, type ChosenDelivery } from './delivery-options';
import { DiscountDialog, PriceDialog, type ManualDiscount } from './draft-adjustments';
import { AddressLines, toForm, toInput } from './draft-cards';

type EditAddressInput = ReturnType<typeof toInput>;
type Line = Order['lines'][number];

/** The staged changes besides quantities and added lines (§5.16.1 operations). */
export type EditExtras = {
  prices: Record<string, { unit_price: string; reason: string }>;
  discount: ManualDiscount | null;
  removedDiscounts: string[];
  shipping: EditAddressInput | null;
  billing: EditAddressInput | null;
  email: string | null;
  delivery: (ChosenDelivery & { price?: { amount: string; reason: string } }) | null;
};

/** The extras a resumed edit staged before. */
export function extrasOf(operations: readonly OrderEditOperation[]): EditExtras {
  const extras: EditExtras = {
    prices: {},
    discount: null,
    removedDiscounts: [],
    shipping: null,
    billing: null,
    email: null,
    delivery: null,
  };
  for (const operation of operations) {
    switch (operation.op) {
      case 'override_price':
        extras.prices[operation.order_line_id] = {
          unit_price: operation.unit_price,
          reason: operation.reason,
        };
        break;
      case 'add_manual_discount':
        extras.discount = {
          value_type: operation.value_type,
          value: operation.value,
          reason: operation.reason,
        };
        break;
      case 'remove_discount':
        extras.removedDiscounts.push(operation.order_discount_id);
        break;
      case 'set_shipping_address':
        extras.shipping = toInput(operation.address);
        break;
      case 'set_billing_address':
        extras.billing = toInput(operation.address);
        break;
      case 'set_customer_email':
        extras.email = operation.email;
        break;
      case 'set_delivery':
        extras.delivery = {
          optionId: operation.option_id,
          pickupPointId: operation.pickup_point_id ?? null,
          pickupPointName: operation.pickup_point_id ?? null,
          ...(operation.price_override
            ? { price: { amount: operation.price_override, reason: operation.reason ?? '' } }
            : {}),
        };
        break;
      case 'add_line':
      case 'update_quantity':
      case 'remove_line':
        break;
    }
  }
  return extras;
}

/** The operations of the extras, staged after the line changes. */
export function extraOperations(extras: EditExtras): OrderEditOperation[] {
  return [
    ...Object.entries(extras.prices).map(([lineId, price]): OrderEditOperation => ({
      op: 'override_price',
      order_line_id: lineId,
      unit_price: price.unit_price,
      reason: price.reason,
    })),
    ...extras.removedDiscounts.map((id): OrderEditOperation => ({
      op: 'remove_discount',
      order_discount_id: id,
    })),
    ...(extras.discount
      ? [{ op: 'add_manual_discount', scope: 'order', ...extras.discount } as OrderEditOperation]
      : []),
    ...(extras.shipping
      ? [{ op: 'set_shipping_address', address: extras.shipping } as OrderEditOperation]
      : []),
    ...(extras.billing
      ? [{ op: 'set_billing_address', address: extras.billing } as OrderEditOperation]
      : []),
    ...(extras.delivery
      ? [
          {
            op: 'set_delivery',
            option_id: extras.delivery.optionId,
            ...(extras.delivery.pickupPointId
              ? { pickup_point_id: extras.delivery.pickupPointId }
              : {}),
            ...(extras.delivery.price
              ? {
                  price_override: extras.delivery.price.amount,
                  reason: extras.delivery.price.reason,
                }
              : {}),
          } as OrderEditOperation,
        ]
      : []),
    ...(extras.email
      ? [{ op: 'set_customer_email', email: extras.email } as OrderEditOperation]
      : []),
  ];
}

/** §12.7 a staff price for an existing line (`draft_orders:override_price`). */
export function EditLinePrice({
  line,
  currency,
  extras,
  busy,
  canOverride,
  onChange,
}: {
  line: Line;
  canOverride: boolean;
  currency: string;
  extras: EditExtras;
  busy: boolean;
  onChange: (next: EditExtras) => void;
}) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const staged = extras.prices[line.id];
  const withPrice = (price: EditExtras['prices'][string] | null) => {
    const prices = Object.fromEntries(
      Object.entries(extras.prices).filter(([key]) => key !== line.id),
    );
    if (price) prices[line.id] = price;
    onChange({ ...extras, prices });
    setOpen(false);
  };
  return (
    <>
      {staged ? (
        <p className="text-muted-fg text-xs">
          {t(m.priced, { price: format.money(staged.unit_price, currency), reason: staged.reason })}
        </p>
      ) : null}
      {canOverride ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setOpen(true);
          }}
        >
          {t(dm.adjust.price)}
        </Button>
      ) : null}
      {open ? (
        <PriceDialog
          title={t(dm.adjust.priceTitle, { name: line.product_name })}
          initial={staged?.unit_price ?? line.unit_price.gross}
          initialReason={staged?.reason ?? ''}
          busy={busy}
          onSave={(price, reason) => {
            withPrice({ unit_price: price, reason });
          }}
          onReset={
            staged
              ? () => {
                  withPrice(null);
                }
              : undefined
          }
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** §12.7 the order discounts: remove one, or add a manual discount (`discounts:apply_manual`). */
export function EditDiscounts({
  order,
  extras,
  busy,
  canDiscount,
  onChange,
}: {
  order: Order;
  extras: EditExtras;
  busy: boolean;
  canDiscount: boolean;
  onChange: (next: EditExtras) => void;
}) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const discounts = order.discounts.filter((discount) => discount.scope === 'order');
  const valueOf = (type: string, value: string, amount: string) =>
    type === 'percentage' ? `${value} %` : format.money(amount, order.currency);
  return (
    <section className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{t(m.discounts.title)}</h2>
      {discounts.map((discount) => {
        const removed = extras.removedDiscounts.includes(discount.id);
        return (
          <div key={discount.id} className="flex items-center justify-between gap-2">
            <div className={removed ? 'text-muted-fg line-through' : undefined}>
              <p>{discount.voucher_code ?? discount.name}</p>
              <p className="text-muted-fg num text-xs">
                {valueOf(discount.value_type, discount.value, discount.amount)}
              </p>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                onChange({
                  ...extras,
                  removedDiscounts: removed
                    ? extras.removedDiscounts.filter((id) => id !== discount.id)
                    : [...extras.removedDiscounts, discount.id],
                });
              }}
            >
              {t(removed ? m.discounts.restore : m.discounts.remove)}
            </Button>
          </div>
        );
      })}
      {extras.discount ? (
        <div className="flex items-center justify-between gap-2">
          <p>
            {t(m.discounts.staged, {
              value: valueOf(
                extras.discount.value_type,
                extras.discount.value,
                extras.discount.value,
              ),
              reason: extras.discount.reason,
            })}
          </p>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              onChange({ ...extras, discount: null });
            }}
          >
            {t(m.discounts.unstage)}
          </Button>
        </div>
      ) : canDiscount ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            setOpen(true);
          }}
        >
          {t(dm.adjust.orderDiscount)}
        </Button>
      ) : null}
      {open ? (
        <DiscountDialog
          title={t(dm.adjust.orderDiscountTitle)}
          busy={busy}
          onSave={(discount) => {
            onChange({ ...extras, discount });
            setOpen(false);
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** §12.7 the customer email and the addresses, changed in the edit. */
export function EditContact({
  order,
  client,
  extras,
  busy,
  onChange,
}: {
  order: Order;
  client: ApiClientOptions & { environmentId: string };
  extras: EditExtras;
  busy: boolean;
  onChange: (next: EditExtras) => void;
}) {
  const t = useT();
  const [email, setEmail] = useState(extras.email ?? order.customer_email ?? '');
  const [editing, setEditing] = useState<'shipping' | 'billing' | null>(null);
  const [form, setForm] = useState<Address | null>(null);
  const country = order.shipping_address?.country ?? order.billing_address?.country ?? 'BA';
  const current = (field: 'shipping' | 'billing') =>
    extras[field] ?? (field === 'shipping' ? order.shipping_address : order.billing_address);
  const trimmed = email.trim();
  const emailChanged = trimmed !== '' && trimmed !== (extras.email ?? order.customer_email ?? '');
  return (
    <section className="border-border flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{t(m.contact.title)}</h2>
      <label className="flex flex-col gap-1">
        <span>{t(m.contact.email)}</span>
        <Input
          type="email"
          disabled={busy}
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
      </label>
      {emailChanged ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            onChange({ ...extras, email: trimmed === order.customer_email ? null : trimmed });
          }}
        >
          {t(m.contact.useEmail)}
        </Button>
      ) : null}
      {(['shipping', 'billing'] as const).map((field) => (
        <div key={field}>
          <div className="mb-1 flex items-center justify-between">
            <h3 className="font-medium">
              {t(field === 'shipping' ? dm.address.shipping : dm.address.billing)}
            </h3>
            <span className="flex gap-1">
              {extras[field] ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    onChange({ ...extras, [field]: null });
                  }}
                >
                  {t(m.contact.undo)}
                </Button>
              ) : null}
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                aria-label={`${t(dm.address.edit)} ${t(field === 'shipping' ? dm.address.shipping : dm.address.billing)}`}
                onClick={() => {
                  setForm(toForm(current(field), country));
                  setEditing(field);
                }}
              >
                {t(dm.address.edit)}
              </Button>
            </span>
          </div>
          {extras[field] ? <p className="text-warn-fg text-xs">{t(m.contact.changed)}</p> : null}
          <AddressLines address={current(field)} />
        </div>
      ))}
      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
        title={t(editing === 'billing' ? dm.address.billing : dm.address.shipping)}
        footer={
          <Button
            variant="primary"
            disabled={busy || !form}
            onClick={() => {
              if (!editing || !form) return;
              onChange({ ...extras, [editing]: toInput(form) });
              setEditing(null);
            }}
          >
            {t(dm.address.save)}
          </Button>
        }
      >
        {form ? (
          <AddressForm api={client} value={form} onChange={setForm} channelId={order.channel.id} />
        ) : null}
      </Dialog>
    </section>
  );
}

/**
 * §12.7 the delivery: the options for the order as it stands on the screen, so a new address and a
 * delivery that reaches it can be chosen one after the other.
 */
export function EditDelivery({
  order,
  client,
  editId,
  operations,
  extras,
  busy,
  canOverride,
  onChange,
}: {
  order: Order;
  client: ApiClientOptions & { environmentId: string };
  /** `draft_orders:override_price`: a staff price for the delivery. */
  canOverride: boolean;
  editId: string;
  operations: OrderEditOperation[];
  extras: EditExtras;
  busy: boolean;
  onChange: (next: EditExtras) => void;
}) {
  const t = useT();
  const { data, isPending } = useQuery({
    ...operationQueryOptions(client, orderEditDeliveryOptions, { edit_id: editId, operations }),
    placeholderData: (previous) => previous,
    retry: false,
  });
  const options = data?.options ?? [];
  const format = useFormat();
  const [pricing, setPricing] = useState(false);
  const chosen = extras.delivery ?? deliveryOf(order.delivery.snapshot);
  const option = options.find((entry) => entry.id === chosen?.optionId);
  const price = extras.delivery?.price;
  const shipping = order.totals.shipping;
  // What the customer pays now, or the price of a delivery chosen in this edit.
  const currentPrice = extras.delivery
    ? (option?.price?.amount ?? '0')
    : order.display_gross_prices
      ? shipping.gross
      : shipping.net;
  return (
    <section className="border-border rounded-lg border p-3 text-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">{t(dm.delivery.title)}</h2>
        {extras.delivery ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              onChange({ ...extras, delivery: null });
            }}
          >
            {t(m.contact.undo)}
          </Button>
        ) : null}
      </div>
      {extras.delivery ? <p className="text-warn-fg text-xs">{t(m.contact.changed)}</p> : null}
      {options.length === 0 && !isPending ? (
        <p className="text-muted-fg">{t(dm.delivery.none)}</p>
      ) : (
        <DeliveryOptions
          options={options}
          chosen={chosen}
          country={(extras.shipping ?? order.shipping_address)?.country ?? 'BA'}
          disabled={busy}
          onChoose={(delivery) => {
            onChange({ ...extras, delivery });
          }}
        />
      )}
      {price ? (
        <p className="text-muted-fg mt-2 text-xs">
          {t(m.priced, {
            price: format.money(price.amount, order.currency),
            reason: price.reason,
          })}
        </p>
      ) : null}
      {canOverride && chosen && option ? (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          disabled={busy}
          onClick={() => {
            setPricing(true);
          }}
        >
          {t(dm.adjust.deliveryPrice)}
        </Button>
      ) : null}
      {pricing && chosen ? (
        <PriceDialog
          title={t(dm.adjust.deliveryPriceTitle, { name: option?.name ?? '' })}
          initial={price?.amount ?? currentPrice}
          initialReason={price?.reason ?? ''}
          busy={busy}
          onSave={(amount, reason) => {
            onChange({ ...extras, delivery: { ...chosen, price: { amount, reason } } });
            setPricing(false);
          }}
          onClose={() => {
            setPricing(false);
          }}
        />
      ) : null}
    </section>
  );
}
