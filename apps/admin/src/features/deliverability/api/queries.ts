import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { analyticsDeliverability, analyticsMessagingOverview } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export const DELIVERABILITY_RANGES = ['7d', '30d', '90d'] as const;
export type DeliverabilityRange = (typeof DELIVERABILITY_RANGES)[number];

const DAYS: Record<DeliverabilityRange, number> = { '7d': 7, '30d': 30, '90d': 90 };

/** The `from`/`to` dates of a range ending today (UTC); computed per fetch so the key stays the range. */
export function windowOf(range: DeliverabilityRange, now: Date = new Date()) {
  const to = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - (DAYS[range] - 1) * 86_400_000).toISOString().slice(0, 10);
  return { from, to };
}

/** `analytics.messaging_overview` for email over the range (§9.9). */
export function emailOverviewQuery(
  client: ApiClientOptions,
  environmentId: string,
  range: DeliverabilityRange,
) {
  const scoped = { ...client, environmentId };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment in the key identifies it
  return queryOptions({
    queryKey: [analyticsMessagingOverview.name, environmentId, 'email', range] as const,
    queryFn: ({ signal }) =>
      callOperation(
        scoped,
        analyticsMessagingOverview,
        { ...windowOf(range), channel: 'email' },
        { signal },
      ),
  });
}

/** `analytics.deliverability` over the range (§12.16). */
export function deliverabilityQuery(
  client: ApiClientOptions,
  environmentId: string,
  range: DeliverabilityRange,
) {
  const scoped = { ...client, environmentId };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment in the key identifies it
  return queryOptions({
    queryKey: [analyticsDeliverability.name, environmentId, range] as const,
    queryFn: ({ signal }) =>
      callOperation(scoped, analyticsDeliverability, windowOf(range), { signal }),
  });
}
