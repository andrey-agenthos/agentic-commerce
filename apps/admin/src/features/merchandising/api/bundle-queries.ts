import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import { bundleAvailability, bundleGet, variantList, type Variant } from '@commerce/contracts';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { useToast } from '../../../shared/ui';
import { bundleMessages as m } from '../lib/bundle-messages';

export type Client = ApiClientOptions & { environmentId: string };
/** A sales channel the bundle product is listed in. */
export type BundleChannel = { id: string; name: string; currency: string };

export function bundleQuery(client: Client, productId: string) {
  return queryOptions(operationQueryOptions(client, bundleGet, { product_id: productId }));
}

/** Whether the price of a product follows the items of its bundle (BR-F11-20), so nobody types it. */
export function usePriceManaged(
  client: Client,
  product: { id: string; product_type: { kind: string } },
  enabled = true,
): boolean {
  const bundle = useQuery({
    ...bundleQuery(client, product.id),
    enabled: enabled && product.product_type.kind === 'bundle',
  });
  return bundle.data?.definition.price_managed ?? false;
}

export function bundleAvailabilityQuery(client: Client, variantId: string, channelId: string) {
  return queryOptions(
    operationQueryOptions(client, bundleAvailability, {
      bundle_variant_id: variantId,
      channel_id: channelId,
    }),
  );
}

/** Names, prices and costs of the variants a bundle refers to. */
export function bundleItemsQuery(client: Client, ids: readonly string[]) {
  const sorted = [...new Set(ids)].sort();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- the client is one per environment
  return queryOptions({
    queryKey: ['variant.list', client.environmentId, 'bundle-items', sorted],
    queryFn: async ({ signal }) => {
      const found = new Map<string, Variant>();
      // The list answers at most 100 rows a page.
      for (let start = 0; start < sorted.length; start += 100) {
        const page = await callOperation(
          client,
          variantList,
          {
            first: 100,
            filter: JSON.stringify({ and: [{ id: { in: sorted.slice(start, start + 100) } }] }),
          },
          { signal },
        );
        for (const variant of page.items) found.set(variant.id, variant);
      }
      return found;
    },
    enabled: sorted.length > 0,
  });
}

const REASONS: Record<string, MessageDescriptor> = {
  gift_card_component: m.components.giftCard,
  used_by_components: m.groups.inUse,
};

/** Runs one save of a bundle dialog: refreshes the bundle, says "saved" or keeps the problem. */
export function useBundleSave(onSaved: () => void) {
  const t = useT();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (call: () => Promise<unknown>) => {
    setProblem(null);
    setBusy(true);
    try {
      await call();
      await queryClient.invalidateQueries({ queryKey: ['bundle.get'] });
      void queryClient.invalidateQueries({ queryKey: ['bundle.availability'] });
      show({ message: t(m.saved) });
      onSaved();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const reason = REASONS[String(first?.details?.['reason'])];
      if (first?.code === 'CONFLICT') setProblem(t(m.conflict));
      else setProblem(reason ? t(reason) : (first?.message ?? t(m.failed)));
    } finally {
      setBusy(false);
    }
  };
  return { run, problem, setProblem, busy };
}
