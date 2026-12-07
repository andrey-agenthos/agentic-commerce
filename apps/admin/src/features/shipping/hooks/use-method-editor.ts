import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  shippingMethodCreate,
  shippingMethodExcludeProducts,
  shippingMethodGet,
  shippingMethodIncludeProducts,
  shippingMethodSetChannelListings,
  shippingMethodSetPostalRules,
  shippingMethodSetTiers,
  shippingMethodTranslate,
  shippingMethodUpdate,
  type ShippingMethod,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { methodQuery, zoneQuery } from '../api/queries';
import {
  createSchema,
  listingPayload,
  localizeMethodError,
  methodBody,
  methodIssues,
  methodToValues,
  parseIds,
  rulesPayload,
  schemaPayload,
  tiersPayload,
  updateSchema,
  type MethodValues,
} from '../lib/method-form';
import { useChannels } from './use-channels';
import { useEnvironment } from './use-environment';

type MethodEditorOptions = {
  method: ShippingMethod;
  /** The channels the zone is assigned to: the method is priced in these. */
  zoneChannelIds: readonly string[];
  onSaved?: (method: ShippingMethod) => void;
};

const CHUNK = 1000;

function chunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += CHUNK) out.push(items.slice(at, at + CHUNK));
  return out;
}

/**
 * The form of a shipping method (F17 §12.4): fields by `shipping_method.update` (or `create`);
 * listings, tiers, postal rules, exclusions and translations by their own operations.
 */
export function useMethodEditor({ method, zoneChannelIds, onSaved }: MethodEditorOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  const { api, client, environmentId } = useEnvironment();
  const channels = useChannels();
  const creating = method.id === '';
  const channelName = (id: string) => channels.find((channel) => channel.id === id)?.name;
  const toValues = (source: ShippingMethod) => methodToValues(source, zoneChannelIds);

  return useDetailForm<MethodValues, ShippingMethod>({
    resource: method,
    toValues,
    schema: creating ? createSchema : updateSchema,
    toPayload: (values) => schemaPayload(values, method.id, method.shipping_zone_id),
    validate: (values) => methodIssues(values, t, (id) => channelName(id) ?? id),
    fetchLatest: () => callOperation(client, shippingMethodGet, { id: method.id }),
    rowKeys: {
      listings: 'channel_id',
      tiers: 'key',
      postal_rules: 'key',
      translations: 'locale',
    },
    onSaved: (saved) => {
      queryClient.setQueryData(methodQuery(api, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['shipping_method.list'] });
      void queryClient.invalidateQueries({
        queryKey: zoneQuery(api, environmentId, saved.shipping_zone_id).queryKey,
      });
      void queryClient.invalidateQueries({ queryKey: ['shipping_zone.list'] });
      onSaved?.(saved);
    },
    save: async ({ values, changed, base }) => {
      const context = { t, channelName, tierChannel: undefined as string | undefined };
      try {
        const translate = async (id: string, locale: string, name: string | null) => {
          await callOperation(client, shippingMethodTranslate, {
            id,
            locale,
            name,
            translated_by: 'human',
          });
        };
        if (base.id === '') {
          const listed = values.listings.filter((listing) => listing.listed);
          const body = methodBody(values, null, {});
          const created = await callOperation(client, shippingMethodCreate, {
            ...body,
            name: values.name.trim(),
            shipping_zone_id: base.shipping_zone_id,
            fulfillment_type: values.fulfillment_type,
            channel_listings: listed.map(listingPayload),
            tiers: listed.flatMap((listing) =>
              tiersPayload(values, listing.channel_id).map((tier) => ({
                ...tier,
                channel_id: listing.channel_id,
              })),
            ),
            postal_rules: rulesPayload(values),
            excluded_product_ids: parseIds(values.exclude_ids),
          });
          for (const row of values.translations) {
            await translate(created.id, row.locale.trim(), row.name.trim() || null);
          }
          return values.translations.length > 0
            ? await callOperation(client, shippingMethodGet, { id: created.id })
            : created;
        }
        const id = base.id;
        const before = toValues(base);
        const touched = new Set(changed);
        const body = methodBody(values, touched, base.rate_config);
        if (Object.keys(body).length > 0) {
          await callOperation(client, shippingMethodUpdate, {
            ...body,
            id,
            expected_version: base.version,
          });
        }
        if (touched.has('listings')) {
          const listed = values.listings.filter((listing) => listing.listed);
          const removed = before.listings
            .filter(
              (was) =>
                was.listed &&
                !values.listings.some((now) => now.channel_id === was.channel_id && now.listed),
            )
            .map((was) => was.channel_id);
          await callOperation(client, shippingMethodSetChannelListings, {
            id,
            upsert: listed.map(listingPayload),
            remove_channel_ids: removed,
          });
        }
        const tierChannels = new Set([
          ...values.listings.map((listing) => listing.channel_id),
          ...before.tiers.map((tier) => tier.channel_id),
        ]);
        for (const channelId of tierChannels) {
          const now = tiersPayload(values, channelId);
          const was = tiersPayload(before, channelId);
          if (JSON.stringify(now) === JSON.stringify(was)) continue;
          context.tierChannel = channelId;
          await callOperation(client, shippingMethodSetTiers, {
            id,
            channel_id: channelId,
            tiers: now,
          });
        }
        context.tierChannel = undefined;
        if (touched.has('postal_rules')) {
          await callOperation(client, shippingMethodSetPostalRules, {
            id,
            rules: rulesPayload(values),
          });
        }
        for (const part of chunks(parseIds(values.exclude_ids))) {
          await callOperation(client, shippingMethodExcludeProducts, { id, product_ids: part });
        }
        for (const part of chunks(parseIds(values.include_ids))) {
          await callOperation(client, shippingMethodIncludeProducts, { id, product_ids: part });
        }
        if (touched.has('translations')) {
          const now = new Map(
            values.translations.map((row) => [row.locale.trim(), row.name.trim()]),
          );
          const was = new Map(before.translations.map((row) => [row.locale, row.name]));
          for (const [locale, name] of now) {
            if (was.get(locale) !== name) await translate(id, locale, name || null);
          }
          for (const locale of was.keys()) {
            if (!now.has(locale)) await translate(id, locale, null);
          }
        }
        return await callOperation(client, shippingMethodGet, { id });
      } catch (error) {
        throw error instanceof ApiRequestError ? localizeMethodError(error, context) : error;
      }
    },
  });
}
