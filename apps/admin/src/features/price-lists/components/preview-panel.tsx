import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { priceExplain, type PriceListDetail } from '@commerce/contracts';
import { useState } from 'react';
import type { z } from 'zod';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, StatusBadge } from '../../../shared/ui';
import { priceListMessages as m } from '../lib/messages';

type Channel = { id: string; name: string; currency: string };
type Explanation = z.output<typeof priceExplain.output>;

type Props = {
  list: PriceListDetail;
  client: ApiClientOptions;
  channels: readonly Channel[];
};

/** The Preview tab and price explain (F12 §12.9): why a customer pays what they pay. */
export function PreviewPanel({ list, client, channels }: Props) {
  const t = useT();
  const usable = channels.filter((channel) => channel.currency === list.currency);
  const [channel, setChannel] = useState(list.channel_id ?? usable[0]?.id ?? '');
  const [variant, setVariant] = useState('');
  const [customer, setCustomer] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [result, setResult] = useState<Explanation | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const check = async () => {
    setProblem(null);
    try {
      setResult(
        await callOperation(client, priceExplain, {
          channel_id: channel,
          variant_id: variant.trim(),
          ...(customer.trim() === '' ? {} : { customer_id: customer.trim() }),
          quantity: Number(quantity) || 1,
        }),
      );
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.detail.actionFailed));
    }
  };

  const input = (id: string, label: string, value: string, set: (value: string) => void) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Input
        id={id}
        className="num"
        value={value}
        onChange={(event) => {
          set(event.target.value);
        }}
      />
    </div>
  );

  const resolved = result?.result;
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1">
          <label htmlFor="preview-channel" className="text-sm font-medium">
            {t(m.preview.channel)}
          </label>
          <Select
            id="preview-channel"
            value={channel}
            onValueChange={setChannel}
            options={usable.map((item) => ({ value: item.id, label: item.name }))}
          />
        </div>
        {input('preview-quantity', t(m.preview.quantity), quantity, setQuantity)}
        {input('preview-variant', t(m.preview.variantId), variant, setVariant)}
        {input('preview-customer', t(m.preview.customerId), customer, setCustomer)}
      </div>
      <div>
        <Button
          variant="primary"
          disabled={variant.trim() === '' || channel === ''}
          onClick={() => {
            void check();
          }}
        >
          {t(m.preview.check)}
        </Button>
      </div>
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {resolved ? (
        <section className="flex flex-col gap-3" aria-live="polite">
          {resolved.available ? (
            <p className="text-sm font-semibold">
              {t(m.preview.result, {
                price: resolved.base_unit_price ?? '',
                currency: resolved.currency ?? '',
              })}
            </p>
          ) : (
            <p className="text-sm">{t(m.preview.unavailable)}</p>
          )}
          <p className="text-muted-fg text-sm">
            {t(m.preview.sources[resolved.source])}
            {resolved.capped ? ` · ${t(m.preview.capped)}` : ''}
          </p>
          <p className="text-muted-fg text-sm">
            {t(m.preview.interplay[result.promotion_interplay.catalogue_promotions])}
          </p>
          <h2 className="text-sm font-semibold">{t(m.preview.considered)}</h2>
          <ul className="flex flex-col gap-1 text-sm">
            {result.considered.map((item) => (
              <li key={item.price_list.id} className="flex items-center gap-2">
                <span>{item.price_list.name}</span>
                <span className="text-muted-fg num">{item.computed ?? ''}</span>
                {item.winner ? (
                  <StatusBadge tone="ok">{t(m.preview.winner)}</StatusBadge>
                ) : item.excluded_reason ? (
                  <StatusBadge tone="neutral">
                    {t(m.preview.reasons[item.excluded_reason])}
                  </StatusBadge>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
