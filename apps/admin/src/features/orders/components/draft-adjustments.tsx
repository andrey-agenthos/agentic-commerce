import { callOperation } from '@commerce/api-client';
import {
  customerList,
  draftOrderLineUpdate,
  draftOrderRemoveManualDiscount,
  draftOrderSetDelivery,
  draftOrderSetManualDiscount,
  draftOrderUpdate,
  type DraftOrder,
} from '@commerce/contracts';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button, Dialog, Input, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { draftMessages as m } from '../lib/draft-messages';
import type { DraftEditor } from './draft-cards';

type Line = DraftOrder['lines'][number];

/** `Money` of the draft operations: a non-negative amount with at most 4 decimals. */
const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const validMoney = (value: string) => MONEY.test(value.trim());

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A staff price with its reason (lines and delivery of drafts and edits). */
export function PriceDialog({
  title,
  initial,
  initialReason,
  busy,
  onSave,
  onReset,
  onClose,
}: {
  title: string;
  initial: string;
  initialReason: string;
  busy: boolean;
  onSave: (price: string, reason: string) => void;
  /** Shown when a staff price is set: back to the catalogue price. */
  onReset?: (() => void) | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const [price, setPrice] = useState(initial);
  const [reason, setReason] = useState(initialReason);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      footer={
        <>
          {onReset ? (
            <Button disabled={busy} onClick={onReset}>
              {t(m.adjust.priceReset)}
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={busy || !validMoney(price) || reason.trim() === ''}
            onClick={() => {
              onSave(price.trim(), reason.trim());
            }}
          >
            {t(m.adjust.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t(m.adjust.priceLabel)}>
          <Input
            inputMode="decimal"
            value={price}
            onChange={(event) => {
              setPrice(event.target.value);
            }}
          />
        </Field>
        <Field label={t(m.adjust.reason)}>
          <Input
            value={reason}
            maxLength={255}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </Field>
      </div>
    </Dialog>
  );
}

export type ManualDiscount = { value_type: 'fixed' | 'percentage'; value: string; reason: string };

/** A manual discount (order or line): percentage up to 100 or an amount, with a reason. */
export function DiscountDialog({
  title,
  busy,
  onSave,
  onClose,
}: {
  title: string;
  busy: boolean;
  onSave: (discount: ManualDiscount) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [type, setType] = useState<'fixed' | 'percentage'>('percentage');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const valid =
    validMoney(value) &&
    Number(value) > 0 &&
    (type === 'fixed' || Number(value) <= 100) &&
    reason.trim() !== '';
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      footer={
        <Button
          variant="primary"
          disabled={busy || !valid}
          onClick={() => {
            onSave({ value_type: type, value: value.trim(), reason: reason.trim() });
          }}
        >
          {t(m.adjust.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <RadioGroup
          value={type}
          onValueChange={(next) => {
            setType(next === 'fixed' ? 'fixed' : 'percentage');
          }}
        >
          {(['percentage', 'fixed'] as const).map((option) => (
            <label key={option} className="flex items-center gap-2 text-sm">
              <RadioGroupItem value={option} />
              <span>{t(m.adjust[option])}</span>
            </label>
          ))}
        </RadioGroup>
        <Field label={t(m.adjust.value)}>
          <Input
            inputMode="decimal"
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
            }}
          />
        </Field>
        <Field label={t(m.adjust.reason)}>
          <Input
            value={reason}
            maxLength={255}
            onChange={(event) => {
              setReason(event.target.value);
            }}
          />
        </Field>
      </div>
    </Dialog>
  );
}

const setDiscount = (editor: DraftEditor, line: Line | null, discount: ManualDiscount) =>
  editor.change((version) =>
    callOperation(editor.client, draftOrderSetManualDiscount, {
      id: editor.draft.id,
      expected_version: version,
      scope: line ? 'line' : 'order',
      ...(line ? { line_id: line.id } : {}),
      ...discount,
    }),
  );

const setLinePrice = (editor: DraftEditor, line: Line, price: string | null, reason?: string) =>
  editor.change((version) =>
    callOperation(editor.client, draftOrderLineUpdate, {
      id: editor.draft.id,
      expected_version: version,
      line_id: line.id,
      price_override: price,
      ...(reason === undefined ? {} : { reason }),
    }),
  );

const removeDiscount = (editor: DraftEditor, line: Line | null) =>
  editor.change((version) =>
    callOperation(editor.client, draftOrderRemoveManualDiscount, {
      id: editor.draft.id,
      expected_version: version,
      scope: line ? 'line' : 'order',
      ...(line ? { line_id: line.id } : {}),
    }),
  );

/** §12.6 per line: the staff price and the manual line discount, with what is set now. */
export function LineAdjustments({ editor, line }: { editor: DraftEditor; line: Line }) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState<'price' | 'discount' | null>(null);
  const { busy, canWrite, canOverridePrice, canDiscount, draft } = editor;
  const discount = line.unit_discount;
  const discountValue =
    discount === null
      ? ''
      : discount.type === 'percentage' && discount.value !== null
        ? `${discount.value} %`
        : format.money(discount.amount, draft.currency);
  return (
    <div className="flex flex-col gap-1 text-xs">
      {line.is_price_overridden ? (
        <p className="text-muted-fg">
          {t(m.adjust.overridden, { reason: line.price_override_reason ?? '' })}
        </p>
      ) : null}
      {discount !== null ? (
        <p className="text-muted-fg">
          {t(m.adjust.lineDiscount, { value: discountValue, reason: discount.reason ?? '' })}
        </p>
      ) : null}
      {canWrite ? (
        <div className="flex flex-wrap gap-1">
          {canOverridePrice ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setOpen('price');
              }}
            >
              {t(m.adjust.price)}
            </Button>
          ) : null}
          {canDiscount ? (
            discount === null ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setOpen('discount');
                }}
              >
                {t(m.adjust.discount)}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  void removeDiscount(editor, line);
                }}
              >
                {t(m.adjust.removeDiscount)}
              </Button>
            )
          ) : null}
        </div>
      ) : null}
      {open === 'price' ? (
        <PriceDialog
          title={t(m.adjust.priceTitle, { name: line.product_name })}
          initial={draft.display_gross_prices ? line.unit_price.gross : line.unit_price.net}
          initialReason={line.price_override_reason ?? ''}
          busy={busy}
          onSave={(price, reason) => {
            void setLinePrice(editor, line, price, reason).then((done) => {
              if (done) setOpen(null);
            });
          }}
          onReset={
            line.is_price_overridden
              ? () => {
                  void setLinePrice(editor, line, null).then((done) => {
                    if (done) setOpen(null);
                  });
                }
              : undefined
          }
          onClose={() => {
            setOpen(null);
          }}
        />
      ) : null}
      {open === 'discount' ? (
        <DiscountDialog
          title={t(m.adjust.discountTitle, { name: line.product_name })}
          busy={busy}
          onSave={(discount) => {
            void setDiscount(editor, line, discount).then((done) => {
              if (done) setOpen(null);
            });
          }}
          onClose={() => {
            setOpen(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** §12.6 Discounts card: the one manual discount of the order (BR-F18-22). */
export function OrderManualDiscount({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const { draft, busy, canWrite, canDiscount } = editor;
  const manual = draft.discounts.find(
    (discount) => discount.scope === 'order' && discount.source === 'manual',
  );
  return (
    <div className="mt-3 flex flex-col gap-1">
      {manual ? (
        <div className="flex items-center justify-between gap-2">
          <span>
            {t(m.adjust.manual, {
              value:
                manual.value_type === 'percentage'
                  ? `${manual.value} %`
                  : format.money(manual.amount, draft.currency),
              reason: manual.reason ?? '',
            })}
          </span>
          {canWrite && canDiscount ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                void removeDiscount(editor, null);
              }}
            >
              {t(m.adjust.removeDiscount)}
            </Button>
          ) : null}
        </div>
      ) : canWrite && canDiscount ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            setOpen(true);
          }}
        >
          {t(m.adjust.orderDiscount)}
        </Button>
      ) : null}
      {open ? (
        <DiscountDialog
          title={t(m.adjust.orderDiscountTitle)}
          busy={busy}
          onSave={(discount) => {
            void setDiscount(editor, null, discount).then((done) => {
              if (done) setOpen(false);
            });
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** §12.6 Delivery card: a staff price for the chosen option (`draft_orders:override_price`). */
export function DeliveryPrice({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, canOverridePrice, change } = editor;
  const [open, setOpen] = useState(false);
  const method = draft.delivery.method;
  if (!canWrite || !canOverridePrice || !method?.id) return null;
  const optionId = method.id;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="mt-2"
        disabled={busy}
        onClick={() => {
          setOpen(true);
        }}
      >
        {t(m.adjust.deliveryPrice)}
      </Button>
      {open ? (
        <PriceDialog
          title={t(m.adjust.deliveryPriceTitle, { name: method.name ?? '' })}
          initial={
            draft.display_gross_prices ? draft.totals.shipping.gross : draft.totals.shipping.net
          }
          initialReason=""
          busy={busy}
          onSave={(price, reason) => {
            void change((version) =>
              callOperation(client, draftOrderSetDelivery, {
                id: draft.id,
                expected_version: version,
                option_id: optionId,
                price_override: price,
                reason,
              }),
            ).then((done) => {
              if (done) setOpen(false);
            });
          }}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}

/** §12.6 Customer card: find a customer account (`customer.list`) or remove it. */
export function CustomerPick({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, canReadCustomers, change } = editor;
  const customer = draft.customer && !draft.customer.is_guest ? draft.customer : null;
  const setCustomer = (customerId: string | null) =>
    change((version) =>
      callOperation(client, draftOrderUpdate, {
        id: draft.id,
        expected_version: version,
        customer_id: customerId,
      }),
    );
  return (
    <div className="mb-3 flex flex-col gap-2">
      {customer ? (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium">
              {[customer.first_name, customer.last_name].filter(Boolean).join(' ') ||
                customer.email}
            </p>
            {customer.email ? <p className="text-muted-fg">{customer.email}</p> : null}
          </div>
          {canWrite ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                void setCustomer(null);
              }}
            >
              {t(m.customerPick.clear)}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-fg">{t(m.customerPick.guest)}</p>
      )}
      {canWrite && canReadCustomers ? (
        <EntityPicker
          label={t(m.customerPick.search)}
          value={[]}
          queryKey={['draft-customer-picker']}
          disabled={busy}
          search={async (search) => {
            const page = await callOperation(client, customerList, { first: 20, search });
            return page.items.map((item) => ({
              id: item.id,
              label: [item.first_name, item.last_name].filter(Boolean).join(' ') || item.email,
              secondary: item.email,
            }));
          }}
          onChange={(picked) => {
            const chosen = picked[0];
            if (chosen) void setCustomer(chosen.id);
          }}
        />
      ) : null}
    </div>
  );
}
