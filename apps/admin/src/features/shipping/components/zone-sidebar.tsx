import type { ShippingZone } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { Card, MetadataEditor } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Checkbox, StatusBadge } from '../../../shared/ui';
import { warehousesQuery } from '../api/queries';
import { useChannels } from '../hooks/use-channels';
import { useEnvironment } from '../hooks/use-environment';
import { shippingMessages as m } from '../lib/messages';
import { MultiSelect } from './multi-select';

/** Card "Channels": a checkbox list; a warning badge where no zone country is sold (F17 §12.2). */
export function ChannelsCard({ warnings }: { warnings: ShippingZone['warnings'] }) {
  const t = useT();
  const readOnly = useReadOnly();
  const channels = useChannels();
  const { control } = useFormContext();
  const { field, fieldState } = useController({ name: 'channel_ids', control });
  const value = field.value as string[];
  const flagged = new Set(
    warnings
      .filter((warning) => warning.code === 'ZONE_COUNTRIES_NOT_IN_CHANNEL')
      .map((warning) => warning.channel_id),
  );
  return (
    <Card
      title={t(m.form.channels)}
      description={t(m.form.channelsHelp)}
      control={control}
      fields={['channel_ids']}
    >
      {channels.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.form.noChannels)}</p>
      ) : null}
      <ul className="flex flex-col gap-2">
        {channels.map((channel) => (
          <li key={channel.id} className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={value.includes(channel.id)}
                disabled={readOnly}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked ? [...value, channel.id] : value.filter((id) => id !== channel.id),
                  );
                }}
              />
              {channel.name}
              <span className="num text-muted-fg text-xs">{channel.currency}</span>
            </label>
            {flagged.has(channel.id) ? (
              <StatusBadge tone="warn">{t(m.form.channelWarning)}</StatusBadge>
            ) : null}
          </li>
        ))}
      </ul>
      {fieldState.error?.message ? (
        <p role="alert" className="text-bad-fg text-sm">
          {fieldState.error.message}
        </p>
      ) : null}
    </Card>
  );
}

/** Card "Warehouses": the warehouses that ship to the zone; a warning while there are none. */
export function WarehousesCard() {
  const t = useT();
  const readOnly = useReadOnly();
  const { api, environmentId } = useEnvironment();
  const { control } = useFormContext();
  const { field } = useController({ name: 'warehouse_ids', control });
  const value = field.value as string[];
  const { data } = useQuery(warehousesQuery(api, environmentId));
  const options = (data?.items ?? []).map((warehouse) => ({
    value: warehouse.id,
    label: warehouse.name,
  }));
  const nameOf = (id: string) => options.find((option) => option.value === id)?.label ?? id;
  return (
    <Card
      title={t(m.form.warehouses)}
      description={t(m.form.warehousesHelp)}
      control={control}
      fields={['warehouse_ids']}
    >
      {readOnly ? null : (
        <div>
          <MultiSelect
            label={t(m.form.chooseWarehouses)}
            searchLabel={t(m.form.warehouses)}
            emptyText={t(m.form.noWarehouses)}
            value={value}
            options={options}
            onChange={field.onChange}
          />
        </div>
      )}
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1">
          {value.map((id) => (
            <li key={id}>
              <StatusBadge tone="neutral">{nameOf(id)}</StatusBadge>
            </li>
          ))}
        </ul>
      ) : (
        <StatusBadge tone="warn">{t(m.form.warehouseWarning)}</StatusBadge>
      )}
    </Card>
  );
}

export function ZoneMetadataCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.form.metadata)}
      control={control}
      fields={['metadata', 'private_metadata']}
      collapsible
    >
      <MetadataEditor control={control} name="metadata" label={m.form.publicMetadata} />
      <MetadataEditor control={control} name="private_metadata" label={m.form.privateMetadata} />
    </Card>
  );
}
