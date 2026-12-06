import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../../shared/access';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { DateTimeInput } from '../../../../shared/inputs';
import { Checkbox, StatusBadge } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';
import { productMessages } from '../../lib/messages';
import type { ListingValue } from '../../lib/product-form';

type Channel = { slug: string; code: string; name: string; currency: string };

type AvailabilityCardProps = {
  channels: readonly Channel[];
  timeZone: string;
  canPublish: boolean;
  /** Price range of the product per channel (read-only, from the loaded product). */
  ranges: Readonly<Record<string, string>>;
  /** Channels whose variants hold prices: removing one deletes them. */
  priced: ReadonlySet<string>;
};

const blank = (channel: string): ListingValue => ({
  channel,
  is_published: false,
  published_at: '',
  unpublish_at: '',
  visible_in_listings: true,
  available_for_purchase_at: '',
});

/** One row per channel: listed or not, published, dates, purchase date, listings (§12.3.8). */
export function AvailabilityCard({
  channels,
  timeZone,
  canPublish,
  ranges,
  priced,
}: AvailabilityCardProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const { field } = useController({ name: 'channel_listings', control });
  const rows = field.value as ListingValue[];
  const change = (channel: string, patch: Partial<ListingValue>) => {
    field.onChange(rows.map((row) => (row.channel === channel ? { ...row, ...patch } : row)));
  };
  const writable = !readOnly;
  return (
    <Card title={t(m.cards.availability)} control={control} fields={['channel_listings']}>
      {channels.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.availability.none)}</p>
      ) : null}
      {!canPublish ? (
        <p className="text-muted-fg text-xs">{t(m.availability.noPermission)}</p>
      ) : null}
      <ul className="flex flex-col gap-3">
        {channels.map((channel) => {
          const row = rows.find((item) => item.channel === channel.slug);
          const label = t(productMessages.channelLabel, { name: channel.name, code: channel.code });
          return (
            <li
              key={channel.slug}
              className="border-border flex flex-col gap-2 rounded-md border p-3"
            >
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={row !== undefined}
                  disabled={!writable}
                  onCheckedChange={(checked) => {
                    field.onChange(
                      checked
                        ? [...rows, blank(channel.slug)]
                        : rows.filter((item) => item.channel !== channel.slug),
                    );
                  }}
                />
                {t(m.availability.listed, { channel: label })}
              </label>
              {row === undefined && priced.has(channel.slug) ? (
                <p role="status" className="text-warn-fg text-xs">
                  {t(m.availability.removeWarning, { channel: label })}
                </p>
              ) : null}
              {row ? (
                <div className="flex flex-col gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={row.is_published}
                      disabled={!writable || !canPublish}
                      onCheckedChange={(checked) => {
                        change(channel.slug, { is_published: checked });
                      }}
                    />
                    {t(m.availability.published)}
                  </label>
                  {row.is_published ? (
                    <>
                      <DateTimeInput
                        mode="datetime"
                        label={t(m.availability.publishOn)}
                        value={row.published_at}
                        timeZone={timeZone}
                        disabled={!writable || !canPublish}
                        onChange={(value) => {
                          change(channel.slug, { published_at: value });
                        }}
                      />
                      <DateTimeInput
                        mode="datetime"
                        label={t(m.availability.unpublishOn)}
                        value={row.unpublish_at}
                        timeZone={timeZone}
                        disabled={!writable || !canPublish}
                        onChange={(value) => {
                          change(channel.slug, { unpublish_at: value });
                        }}
                      />
                      <DateTimeInput
                        mode="datetime"
                        label={t(m.availability.purchaseFrom)}
                        value={row.available_for_purchase_at}
                        timeZone={timeZone}
                        disabled={!writable || !canPublish}
                        onChange={(value) => {
                          change(channel.slug, { available_for_purchase_at: value });
                        }}
                      />
                    </>
                  ) : null}
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={row.visible_in_listings}
                      disabled={!writable || !canPublish}
                      onCheckedChange={(checked) => {
                        change(channel.slug, { visible_in_listings: checked });
                      }}
                    />
                    {t(m.availability.inListings)}
                  </label>
                  <p className="text-muted-fg text-xs">{t(m.availability.inListingsHelp)}</p>
                  {ranges[channel.slug] ? (
                    <StatusBadge tone="neutral">
                      {t(m.availability.priceRange, { range: ranges[channel.slug] ?? '' })}
                    </StatusBadge>
                  ) : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
