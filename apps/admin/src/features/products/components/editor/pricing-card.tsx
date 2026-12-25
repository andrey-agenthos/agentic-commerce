import { useFormContext, useWatch } from 'react-hook-form';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import type { ListingValue } from '../../lib/product-form';
import { editorMessages as m } from '../../lib/editor-messages';
import { checkGtin } from '../../lib/gtin';
import { WEIGHT_UNITS } from '../../lib/units';
import { CheckboxField, SelectField, TextField } from './fields';
import { PriceTable, type PricedChannel } from './price-table';

type PricingCardProps = {
  /** Every channel of the store; the rows are the ones the product is listed in. */
  channels: readonly PricedChannel[];
  canReadCost: boolean;
  locale: string;
  managed?: boolean;
};

/** Prices per channel, SKU, barcode, weight and inventory of the single variant of a product (§12.3.4). */
export function PricingCard({ channels, canReadCost, locale, managed = false }: PricingCardProps) {
  const t = useT();
  const { control } = useFormContext();
  const listed = useWatch({ control, name: 'channel_listings' }) as ListingValue[];
  const rows = channels.filter((channel) => listed.some((item) => item.channel === channel.id));
  const gtin = useWatch({ control, name: 'variant.gtin' }) as string;
  const check = checkGtin(gtin);
  return (
    <Card title={t(m.cards.pricing)} control={control} fields={['variant', 'channel_listings']}>
      <PriceTable
        prefix="variant."
        channels={rows}
        canReadCost={canReadCost}
        locale={locale}
        managed={managed}
      />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <TextField name="variant.sku" label={t(m.variant.sku)} mono max={64} />
        <TextField
          name="variant.gtin"
          label={t(m.variant.gtin)}
          mono
          inputMode="numeric"
          hint={
            check === null
              ? undefined
              : check.valid
                ? t(m.variant.gtinValid)
                : t(m.variant.gtinInvalid, { expected: check.expected })
          }
        />
        <TextField name="variant.weight_value" label={t(m.variant.weight)} inputMode="decimal" />
        <SelectField
          name="variant.weight_unit"
          label={t(m.variant.weightUnit)}
          options={WEIGHT_UNITS.map((unit) => ({ value: unit, label: unit }))}
        />
      </div>
      <CheckboxField name="variant.track_inventory" label={t(m.variant.trackInventory)} />
      <p className="text-muted-fg text-xs">{t(m.variant.stockPending)}</p>
    </Card>
  );
}
