import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  shippingZoneAssignChannels,
  shippingZoneAssignWarehouses,
  shippingZoneCreate,
  shippingZoneGet,
  shippingZoneUnassignChannels,
  shippingZoneUnassignWarehouses,
  shippingZoneUpdate,
  type ShippingZone,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { zoneQuery } from '../api/queries';
import {
  createSchema,
  localizeZoneError,
  schemaPayload,
  updateSchema,
  zoneBody,
  zoneIssues,
  zoneToValues,
  type ZoneValues,
} from '../lib/zone-form';
import { useChannels } from './use-channels';
import { useCountries } from './use-countries';
import { useEnvironment } from './use-environment';

type ZoneEditorOptions = {
  zone: ShippingZone;
  /** Called with the saved zone (the create page opens it). */
  onSaved?: (zone: ShippingZone) => void;
};

/**
 * The form of a zone (F17 §12.2): fields by `shipping_zone.update` (or `create`), channels and
 * warehouses by their assign and unassign operations, errors re-worded with their details.
 */
export function useZoneEditor({ zone, onSaved }: ZoneEditorOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  const { api, client, environmentId } = useEnvironment();
  const channels = useChannels();
  const { name: countryName } = useCountries();
  const creating = zone.id === '';
  const context = {
    t,
    countryName,
    channelName: (id: string) => channels.find((channel) => channel.id === id)?.name,
  };

  return useDetailForm<ZoneValues, ShippingZone>({
    resource: zone,
    toValues: zoneToValues,
    schema: creating ? createSchema : updateSchema,
    toPayload: (values) => schemaPayload(values, zone.id),
    validate: (values) => zoneIssues(values, t),
    fetchLatest: () => callOperation(client, shippingZoneGet, { id: zone.id }),
    rowKeys: { countries: 'country', metadata: 'key', private_metadata: 'key' },
    onSaved: (saved) => {
      queryClient.setQueryData(zoneQuery(api, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['shipping_zone.list'] });
      void queryClient.invalidateQueries({ queryKey: ['shipping_zone.coverage_check'] });
      onSaved?.(saved);
    },
    save: async ({ values, changed, base }) => {
      try {
        if (base.id === '') {
          return await callOperation(client, shippingZoneCreate, {
            ...zoneBody(values, null),
            name: values.name.trim(),
            channel_ids: values.channel_ids,
            warehouse_ids: values.warehouse_ids,
          });
        }
        const before = zoneToValues(base);
        const diff = (now: readonly string[], was: readonly string[]) => ({
          added: now.filter((id) => !was.includes(id)),
          removed: was.filter((id) => !now.includes(id)),
        });
        const channelDiff = diff(values.channel_ids, before.channel_ids);
        const warehouseDiff = diff(values.warehouse_ids, before.warehouse_ids);
        const id = base.id;
        // Removals first, then the field update, then additions: the overlap rules see the new countries.
        if (channelDiff.removed.length > 0) {
          await callOperation(client, shippingZoneUnassignChannels, {
            id,
            channel_ids: channelDiff.removed,
          });
        }
        if (warehouseDiff.removed.length > 0) {
          await callOperation(client, shippingZoneUnassignWarehouses, {
            id,
            warehouse_ids: warehouseDiff.removed,
          });
        }
        const body = zoneBody(values, new Set(changed));
        if (Object.keys(body).length > 0) {
          // Unassigning may have moved the version on; the update guards against other editors only.
          const removed = channelDiff.removed.length + warehouseDiff.removed.length > 0;
          const current = removed ? await callOperation(client, shippingZoneGet, { id }) : base;
          await callOperation(client, shippingZoneUpdate, {
            ...body,
            id,
            expected_version: current.version,
          });
        }
        if (warehouseDiff.added.length > 0) {
          await callOperation(client, shippingZoneAssignWarehouses, {
            id,
            warehouse_ids: warehouseDiff.added,
          });
        }
        if (channelDiff.added.length > 0) {
          await callOperation(client, shippingZoneAssignChannels, {
            id,
            channel_ids: channelDiff.added,
          });
        }
        return await callOperation(client, shippingZoneGet, { id });
      } catch (error) {
        throw error instanceof ApiRequestError ? localizeZoneError(error, context) : error;
      }
    },
  });
}
