import type { VariantChannelListing } from '@commerce/contracts';
import { useController, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../../shared/access';
import { useT } from '../../../../shared/i18n';
import { Button, Checkbox, Input } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';
import { marginPercent, priceWarnings } from '../../lib/money';
import { productMessages } from '../../lib/messages';
import type { PriceRow } from '../../lib/variant-form';

export type PricedChannel = { id: string; name: string; code: string; currency: string };

type PriceTableProps = {
  /** Form path of the variant values: `variant.` in the product editor, empty on the variant page. */
  prefix: string;
  /** Channels the product is listed in: one row each. */
  channels: readonly PricedChannel[];
  canReadCost: boolean;
  /** Read-only prices from the server (discounted, prior, purchasable), by channel. */
  listings?: readonly VariantChannelListing[];
  locale: string;
  /** The price follows the items of the bundle (F11 BR-F11-20): price and compare-at are read-only. */
  managed?: boolean;
};

function PriceInput({ name, label, disabled }: { name: string; label: string; disabled: boolean }) {
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name, control });
  return (
    <div className="flex flex-col gap-0.5">
      <Input
        {...field}
        value={typeof field.value === 'string' ? field.value : ''}
        aria-label={label}
        aria-invalid={fieldState.error ? true : undefined}
        inputMode="decimal"
        disabled={disabled}
        className="num w-28 text-right"
      />
      {fieldState.error?.message ? (
        <span role="alert" className="text-bad-fg text-xs">
          {fieldState.error.message}
        </span>
      ) : null}
    </div>
  );
}

function money(locale: string, currency: string, value: string | null) {
  return value === null
    ? ''
    : new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(value));
}

/**
 * Price, compare-at, cost and availability per channel of one variant (§12.3.4 and §12.6), with the
 * margin and the warnings the contract does not enforce. Rows exist only for listed channels.
 */
export function PriceTable({
  prefix,
  channels,
  canReadCost,
  listings = [],
  locale,
  managed = false,
}: PriceTableProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const name = `${prefix}prices`;
  const { field } = useController({ name, control });
  const rows = (useWatch({ control, name }) as PriceRow[] | undefined) ?? [];
  if (channels.length === 0) {
    return <p className="text-muted-fg text-sm">{t(m.pricing.addToChannel)}</p>;
  }
  return (
    <>
      {managed ? <p className="text-muted-fg text-xs">{t(m.pricingExtra.managed)}</p> : null}
      <table className="w-full text-sm">
        <caption className="sr-only">{t(m.pricing.channelPrices)}</caption>
        <thead>
          <tr className="text-muted-fg text-left text-xs">
            <th scope="col" className="py-1 pr-2 font-medium">
              {t(m.pricing.channel)}
            </th>
            <th scope="col" className="px-1 font-medium">
              {t(m.pricing.price)}
            </th>
            <th scope="col" className="px-1 font-medium">
              {t(m.pricing.compareAt)}
            </th>
            {canReadCost ? (
              <th scope="col" className="px-1 font-medium">
                {t(m.pricing.cost)}
              </th>
            ) : null}
            <th scope="col" className="px-1 font-medium">
              {t(m.pricing.available)}
            </th>
            {canReadCost ? (
              <th scope="col" className="px-1 text-right font-medium">
                {t(m.pricing.margin)}
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {channels.map((channel) => {
            const index = rows.findIndex((row) => row.channel === channel.id);
            const row = rows[index];
            const label = t(productMessages.channelLabel, {
              name: channel.name,
              code: channel.code,
            });
            const server = listings.find((item) => item.channel === channel.id);
            if (!row) {
              return (
                <tr key={channel.id}>
                  <th scope="row" className="py-1 pr-2 text-left font-normal">
                    {label}
                  </th>
                  <td colSpan={canReadCost ? 5 : 3}>
                    <Button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        field.onChange([
                          ...rows,
                          {
                            channel: channel.id,
                            currency: channel.currency,
                            price: '',
                            compare_at: '',
                            cost: '',
                            is_available_for_purchase: true,
                          } satisfies PriceRow,
                        ]);
                      }}
                    >
                      {t(m.pricingExtra.setPrice, { channel: label })}
                    </Button>
                  </td>
                </tr>
              );
            }
            const warnings = priceWarnings(row);
            const margin = marginPercent(row.price, row.cost);
            const at = `${name}.${String(index)}`;
            return (
              <tr key={channel.id} className="align-top">
                <th scope="row" className="py-1 pr-2 text-left font-normal">
                  {label}
                  <span className="text-muted-fg block text-xs">{channel.currency}</span>
                  {server ? (
                    <>
                      {server.discounted_price !== null ? (
                        <span className="text-muted-fg block text-xs">
                          {t(m.pricingExtra.discountedLabel, {
                            price: money(locale, server.currency, server.discounted_price),
                          })}
                        </span>
                      ) : null}
                      {server.prior_price !== null ? (
                        <span className="text-muted-fg block text-xs">
                          {t(m.pricingExtra.prior, {
                            price: money(locale, server.currency, server.prior_price),
                          })}
                        </span>
                      ) : null}
                      {server.purchasable ? null : (
                        <span className="text-warn-fg block text-xs">
                          {t(m.pricing.notPurchasable, {
                            reason: server.unpurchasable_reason
                              ? t(m.pricing.reasons[server.unpurchasable_reason])
                              : '',
                          })}
                        </span>
                      )}
                    </>
                  ) : null}
                </th>
                <td className="px-1 py-1">
                  <PriceInput
                    name={`${at}.price`}
                    label={`${t(m.pricing.price)}: ${label}`}
                    disabled={readOnly || managed}
                  />
                  {warnings.belowCost ? (
                    <span role="status" className="text-warn-fg block text-xs">
                      {t(m.pricing.belowCost)}
                    </span>
                  ) : null}
                </td>
                <td className="px-1 py-1">
                  <PriceInput
                    name={`${at}.compare_at`}
                    label={`${t(m.pricing.compareAt)}: ${label}`}
                    disabled={readOnly || managed}
                  />
                  {warnings.compareLow ? (
                    <span role="status" className="text-warn-fg block text-xs">
                      {t(m.pricing.compareLow)}
                    </span>
                  ) : null}
                </td>
                {canReadCost ? (
                  <td className="px-1 py-1">
                    <PriceInput
                      name={`${at}.cost`}
                      label={`${t(m.pricing.cost)}: ${label}`}
                      disabled={readOnly}
                    />
                  </td>
                ) : null}
                <td className="px-1 py-2">
                  <Checkbox
                    aria-label={`${t(m.pricing.available)}: ${label}`}
                    checked={row.is_available_for_purchase}
                    disabled={readOnly}
                    onCheckedChange={(checked) => {
                      field.onChange(
                        rows.map((item, position) =>
                          position === index
                            ? { ...item, is_available_for_purchase: checked }
                            : item,
                        ),
                      );
                    }}
                  />
                </td>
                {canReadCost ? (
                  <td className="num px-1 py-2 text-right">
                    {margin === null
                      ? t(m.pricingExtra.noMargin)
                      : t(m.pricingExtra.margin, { margin })}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
