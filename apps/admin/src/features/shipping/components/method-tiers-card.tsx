import { useController, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { useChannels } from '../hooks/use-channels';
import {
  TIER_DIMENSIONS,
  emptyTier,
  tierBasis,
  usesTiers,
  type ListingValues,
  type TierDimension,
  type TierValues,
} from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput, MethodSelect } from './method-fields';

const DIMENSION_LABEL = {
  weight: mm.tiers.dimensionWeight,
  price: mm.tiers.dimensionPrice,
  quantity: mm.tiers.dimensionQuantity,
} as const;
const UNIT_LABEL = {
  weight: mm.tiers.unitWeight,
  price: mm.tiers.unitPrice,
  quantity: mm.tiers.unitQuantity,
} as const;

function ChannelTiers({
  channelId,
  rate,
  basis,
}: {
  channelId: string;
  rate: string;
  basis: TierDimension;
}) {
  const t = useT();
  const readOnly = useReadOnly();
  const channel = useChannels().find((item) => item.id === channelId);
  const { control } = useFormContext();
  const { field } = useController({ name: 'tiers', control });
  const tiers = field.value as TierValues[];
  const table = rate === 'table';
  const rows = tiers
    .map((tier, index) => ({ tier, index }))
    .filter((row) => row.tier.channel_id === channelId);
  const cell = (label: string, row: number) => t(mm.cell, { field: label, row });
  return (
    <section
      aria-label={t(mm.tiers.channel, { channel: channel?.name ?? channelId })}
      className="border-border flex flex-col gap-3 rounded-md border p-3"
    >
      <h3 className="text-sm font-medium">
        {t(mm.tiers.channel, { channel: channel?.name ?? channelId })}
      </h3>
      {rows.length === 0 ? <p className="text-muted-fg text-sm">{t(mm.tiers.empty)}</p> : null}
      {rows.map(({ tier, index }, position) => {
        const row = position + 1;
        const at = (name: string) => `tiers.${String(index)}.${name}`;
        return (
          <div key={tier.key} className="flex flex-wrap items-start gap-2">
            {table ? (
              <>
                <MethodInput
                  className="w-20"
                  name={at('destination_country')}
                  label={cell(t(mm.tiers.country), row)}
                />
                <MethodInput
                  className="w-32"
                  name={at('destination_postal_pattern')}
                  label={cell(t(mm.tiers.postal), row)}
                />
              </>
            ) : null}
            <MethodInput
              className="w-24"
              name={at('min_value')}
              label={cell(t(mm.tiers.from), row)}
            />
            <MethodInput
              className="w-24"
              name={at('max_value')}
              label={cell(t(mm.tiers.to), row)}
            />
            <MethodInput className="w-24" name={at('price')} label={cell(t(mm.tiers.price), row)} />
            <MethodInput
              className="w-24"
              name={at('per_unit_amount')}
              label={cell(t(mm.tiers.perAmount), row)}
            />
            <MethodInput
              className="w-24"
              name={at('per_unit_size')}
              label={cell(t(mm.tiers.perSize), row)}
            />
            {readOnly ? null : (
              <Button
                size="sm"
                variant="ghost"
                aria-label={t(mm.tiers.remove, { row })}
                onClick={() => {
                  field.onChange(tiers.filter((item) => item.key !== tier.key));
                }}
              >
                {t(mm.tiers.remove, { row })}
              </Button>
            )}
          </div>
        );
      })}
      <p className="text-muted-fg text-xs">{t(UNIT_LABEL[basis])}</p>
      {readOnly ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              field.onChange([...tiers, emptyTier(channelId)]);
            }}
          >
            {t(mm.tiers.addIn, { channel: channel?.name ?? channelId })}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Card "Rate tiers" for weight, price and table rates; one tier table per listed channel. */
export function MethodTiersCard() {
  const t = useT();
  const { control } = useFormContext();
  const rate = useWatch({ control, name: 'rate_type' }) as string;
  const dimension = useWatch({ control, name: 'table_dimension' }) as TierDimension;
  const listings = useWatch({ control, name: 'listings' }) as ListingValues[];
  const { fieldState } = useController({ name: 'tiers', control });
  if (!usesTiers(rate)) return null;
  const basis = tierBasis(rate, dimension);
  const listed = listings.filter((listing) => listing.listed);
  return (
    <Card
      title={t(mm.tiers.title)}
      description={t(mm.tiers.description)}
      control={control}
      fields={['tiers', 'table_dimension']}
    >
      {rate === 'table' ? (
        <MethodSelect
          name="table_dimension"
          label={t(mm.tiers.dimension)}
          options={TIER_DIMENSIONS.map((item) => ({
            value: item,
            label: t(DIMENSION_LABEL[item]),
          }))}
        />
      ) : null}
      {fieldState.error?.message ? (
        <p role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          {fieldState.error.message}
        </p>
      ) : null}
      {listed.map((listing) => (
        <ChannelTiers
          key={listing.channel_id}
          channelId={listing.channel_id}
          rate={rate}
          basis={basis}
        />
      ))}
    </Card>
  );
}
