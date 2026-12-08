import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  assetFolderList,
  assetGet,
  assetList,
  assetTranslations,
  assetUsages,
  assetVersions,
  mediaSettingsGet,
} from '@commerce/contracts';
import { infiniteQueryOptions } from '@tanstack/react-query';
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
