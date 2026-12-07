import { useFormContext, useWatch } from 'react-hook-form';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { useChannels } from '../hooks/use-channels';
import { usesTiers, type ListingValues } from '../lib/method-form';
import { methodMessages as mm } from '../lib/method-messages';
import { MethodInput } from './method-fields';
import { ZoneSwitchField } from './zone-fields';

function ChannelListing({
  index,
  listing,
  rate,
}: {
  index: number;
  listing: ListingValues;
  rate: string;
}) {
  const t = useT();
  const channel = useChannels().find((item) => item.id === listing.channel_id);
  const channelName = channel?.name ?? listing.channel_id;
  const at = (field: string) => `listings.${String(index)}.${field}`;
  return (
    <section
      aria-label={t(mm.listings.channel, {
        channel: channelName,
        currency: channel?.currency ?? '',
      })}
      className="border-border flex flex-col gap-3 rounded-md border p-3"
    >
      <h3 className="text-sm font-medium">
        {t(mm.listings.channel, { channel: channelName, currency: channel?.currency ?? '' })}
      </h3>
      <ZoneSwitchField name={at('listed')} label={t(mm.listings.offer, { channel: channelName })} />
      {listing.listed ? (
        <>
          <ZoneSwitchField
            name={at('enabled')}
            label={t(mm.listings.enabled, { channel: channelName })}
          />
          {rate === 'free' ? (
            <p className="text-muted-fg text-sm">{t(mm.listings.freeInfo)}</p>
          ) : null}
          {usesTiers(rate) ? (
            <p className="text-muted-fg text-sm">{t(mm.listings.tiersInfo)}</p>
          ) : null}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {rate === 'flat' || rate === 'per_item' ? (
              <MethodInput name={at('price')} label={`${t(mm.listings.price)} (${channelName})`} />
            ) : null}
            {rate === 'per_item' ? (
              <MethodInput
                name={at('additional_item')}
                label={`${t(mm.listings.additionalItem)} (${channelName})`}
              />
            ) : null}
            <MethodInput
              name={at('min_order_value')}
              label={`${t(mm.listings.minOrder)} (${channelName})`}
            />
            <MethodInput
              name={at('max_order_value')}
              label={`${t(mm.listings.maxOrder)} (${channelName})`}
            />
            <MethodInput
              name={at('free_above')}
              label={`${t(mm.listings.freeAbove)} (${channelName})`}
              hint={t(mm.listings.freeAboveHelp)}
            />
            <MethodInput
              name={at('handling_fee')}
              label={`${t(mm.listings.handling)} (${channelName})`}
            />
            <MethodInput
              name={at('fallback_price')}
              label={`${t(mm.listings.fallback)} (${channelName})`}
              hint={t(mm.listings.fallbackHelp)}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}

/** Card "Pricing by channel" (F17 §12.4): one listing per channel the zone is assigned to. */
export function MethodListingsCard() {
  const t = useT();
  const { control } = useFormContext();
  const listings = useWatch({ control, name: 'listings' }) as ListingValues[];
  const rate = useWatch({ control, name: 'rate_type' }) as string;
  return (
    <Card
      title={t(mm.listings.title)}
      description={t(mm.listings.description)}
      control={control}
      fields={['listings']}
    >
      {listings.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(mm.listings.none)}</p>
      ) : null}
      {listings.map((listing, index) => (
        <ChannelListing key={listing.channel_id} index={index} listing={listing} rate={rate} />
      ))}
    </Card>
  );
}
