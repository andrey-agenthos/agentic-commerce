import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  placementDelete,
  placementExperimentPromoteWinner,
  placementExperimentStart,
  placementExperimentStop,
  placementGet,
  placementList,
  placementUpdate,
  variantList,
  type Placement,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions, useQueryClient } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { allOf } from '../../../shared/list';
import { useToast } from '../../../shared/ui';
import { placementMessages as m } from '../lib/placement-messages';
import type { PlacementsSearch } from '../lib/placement-search';

type Client = ApiClientOptions & { environmentId: string };

/** `placement.list` (§12.6) by key, with the surface and status filters. */
export function placementsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filters: PlacementsSearch,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [placementList.name, environmentId, filters] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => {
      const filter = allOf({
        ...(filters.surface === undefined ? {} : { surface: { eq: filters.surface } }),
        ...(filters.status === undefined ? {} : { status: { eq: filters.status } }),
      });
      return callOperation(
        { ...client, environmentId },
        placementList,
        {
          first: 100,
          ...(filter === undefined ? {} : { filter }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      );
    },
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** One placement (`placement.get`); null when it is gone. */
export function placementQuery(client: ApiClientOptions, environmentId: string, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [placementGet.name, environmentId, id] as const,
    queryFn: async ({ signal }) => {
      try {
        return await callOperation({ ...client, environmentId }, placementGet, { id }, { signal });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/** Variants whose name or SKU matches, for the preview's cart builder. */
export function variantSearch(client: ApiClientOptions, environmentId: string) {
  return async (query: string, signal: AbortSignal): Promise<PickerOption[]> => {
    const page = await callOperation(
      { ...client, environmentId },
      variantList,
      { first: 20, search: query },
      { signal },
    );
    return page.items.map((variant) => ({
      id: variant.id,
      label: variant.display_name,
      secondary: variant.sku ?? undefined,
    }));
  };
}

export function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

type Ref = Pick<Placement, 'id'>;

/** The placement lifecycle calls with their toasts; each refreshes every placement query. */
export function usePlacementActions(client: Client) {
  const t = useT();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const run = async (call: () => Promise<unknown>, done: string) => {
    try {
      await call();
      show({ message: done });
      return true;
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
      return false;
    } finally {
      await queryClient.invalidateQueries();
    }
  };
  return {
    setStatus: (placement: Ref, status: Placement['status']) =>
      run(
        () => callOperation(client, placementUpdate, { id: placement.id, status }),
        t(status === 'paused' ? m.action.paused : m.action.activated),
      ),
    remove: (placement: Ref) =>
      run(() => callOperation(client, placementDelete, { id: placement.id }), t(m.action.deleted)),
    start: (placement: Ref) =>
      run(
        () => callOperation(client, placementExperimentStart, { id: placement.id }),
        t(m.experiment.started),
      ),
    stop: (placement: Ref, winner: string | null) =>
      run(
        () =>
          callOperation(client, placementExperimentStop, {
            id: placement.id,
            ...(winner === null ? {} : { winner }),
          }),
        t(m.experiment.stopped),
      ),
    promote: (placement: Ref, winner: string) =>
      run(
        () => callOperation(client, placementExperimentPromoteWinner, { id: placement.id, winner }),
        t(m.experiment.promoted),
      ),
  };
}
