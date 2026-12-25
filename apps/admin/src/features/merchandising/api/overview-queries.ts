import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  merchandisingHealth,
  merchandisingJobList,
  placementList,
  relationList,
  relationRuleList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

/**
 * F11 §12.9 overview: relations by status, rules, placements and the latest job runs.
 */
export function overviewQuery(client: ApiClientOptions, environmentId: string) {
  const scoped = { ...client, environmentId };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: ['merchandising.overview', environmentId] as const,
    queryFn: async ({ signal }) => {
      const relationsWith = (status: 'active' | 'suggested') =>
        callOperation(
          scoped,
          relationList,
          { first: 1, include_total: true, filter: { status: { eq: status } } },
          { signal },
        );
      const [active, suggested, rules, placements, jobs] = await Promise.all([
        relationsWith('active'),
        relationsWith('suggested'),
        callOperation(scoped, relationRuleList, { first: 100 }, { signal }),
        callOperation(scoped, placementList, { first: 100 }, { signal }),
        callOperation(scoped, merchandisingJobList, { first: 5 }, { signal }),
      ]);
      return {
        activeRelations: active.total_count ?? active.items.length,
        suggestedRelations: suggested.total_count ?? suggested.items.length,
        rules: {
          active: rules.items.filter((rule) => rule.status === 'active').length,
          total: rules.items.length,
        },
        placements: {
          active: placements.items.filter((placement) => placement.status === 'active').length,
          total: placements.items.length,
          experiments: placements.items.filter(
            (placement) => placement.experiment?.status === 'running',
          ).length,
        },
        jobs: jobs.items,
      };
    },
  });
}

/** §12.9 health checklist: relation coverage, products without relations and opportunities. */
export function healthQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    // Under the overview's key: what changes relations refreshes both.
    queryKey: ['merchandising.overview', environmentId, 'health'] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, merchandisingHealth, {}, { signal }),
  });
}
