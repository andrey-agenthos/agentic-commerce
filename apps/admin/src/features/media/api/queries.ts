import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  assetFolderList,
  assetGet,
  assetList,
  assetPreviewUrls,
  assetTranslations,
  assetUsages,
  assetVersions,
  mediaSettingsGet,
  type Asset,
} from '@commerce/contracts';
import { infiniteQueryOptions, useQuery } from '@tanstack/react-query';
import { PAGE_SIZE, libraryInput, type MediaSearch } from '../lib/library';

export function foldersQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, assetFolderList, { first: 100, recursive: true });
}

export function mediaSettingsQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, mediaSettingsGet, {});
}

export function assetQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, assetGet, { id });
}

export function usagesQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, assetUsages, { id, first: 50 });
}

export function versionsQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, assetVersions, { id });
}

export function translationsQuery(api: ApiClientOptions, id: string) {
  return operationQueryOptions(api, assetTranslations, { id });
}

/** The library's pages; the key starts with the operation name so uploads refresh it. */
export function libraryQuery(api: ApiClientOptions, search: MediaSearch) {
  const input = libraryInput(search);
  return infiniteQueryOptions({
    queryKey: [assetList.name, api, 'library', input] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        api,
        assetList,
        {
          ...input,
          first: PAGE_SIZE,
          include_total: true,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** Thumbnail URLs of the ready images among `assets` (F09.13 `asset.preview_urls`). */
export function usePreviews(api: ApiClientOptions, assets: readonly Asset[]): Map<string, string> {
  const ready = assets.filter((asset) => asset.kind === 'image' && asset.status === 'ready');
  // The revision is part of the key: a replaced file gets a fresh URL.
  const revisions = ready.map((asset) => `${asset.id}:${String(asset.delivery_rev)}`);
  const query = useQuery({
    queryKey: [assetPreviewUrls.name, api, revisions] as const,
    queryFn: async ({ signal }) => {
      const urls = new Map<string, string>();
      const ids = ready.map((asset) => asset.id);
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        const answer = await callOperation(api, assetPreviewUrls, { ids: batch }, { signal });
        for (const item of answer.items) if (item.url !== null) urls.set(item.id, item.url);
      }
      return urls;
    },
    staleTime: 5 * 60_000,
    enabled: ready.length > 0,
  });
  return query.data ?? new Map<string, string>();
}
