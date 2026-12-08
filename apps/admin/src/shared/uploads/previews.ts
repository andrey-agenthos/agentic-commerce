import { assetPreviewUrls, type Asset } from '@commerce/contracts';
import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../i18n';
import { uploadMessages } from './messages';
import type { PrecheckProblem } from './precheck';

/**
 * Thumbnail URLs of the ready images among `assets` (F09.13 `asset.preview_urls`), in batches of
 * 100. Shared by the media library and the asset picker (F09.14).
 */
export function usePreviews(
  api: ApiClientOptions,
  assets: readonly Asset[],
  preset?: string,
): Map<string, string> {
  const ready = assets.filter((asset) => asset.kind === 'image' && asset.status === 'ready');
  // The revision is part of the key: a replaced file gets a fresh URL.
  const revisions = ready.map((asset) => `${asset.id}:${String(asset.delivery_rev)}`);
  const query = useQuery({
    queryKey: [assetPreviewUrls.name, api, preset ?? null, revisions] as const,
    queryFn: async ({ signal }) => {
      const urls = new Map<string, string>();
      const ids = ready.map((asset) => asset.id);
      for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = ids.slice(offset, offset + 100);
        const answer = await callOperation(
          api,
          assetPreviewUrls,
          { ids: batch, ...(preset === undefined ? {} : { preset }) },
          { signal },
        );
        for (const item of answer.items) if (item.url !== null) urls.set(item.id, item.url);
      }
      return urls;
    },
    staleTime: 5 * 60_000,
    enabled: ready.length > 0,
  });
  return query.data ?? new Map<string, string>();
}

/** The text of a pre-check problem (§12.3 inline errors). */
export function useProblemText() {
  const t = useT();
  const format = useFormat();
  return (problem: PrecheckProblem, file: File): string => {
    switch (problem.code) {
      case 'EMPTY':
        return t(uploadMessages.errors.EMPTY);
      case 'TYPE':
        return t(uploadMessages.errors.TYPE);
      case 'TOO_LARGE':
        return t(uploadMessages.errors.TOO_LARGE, {
          size: format.bytes(file.size),
          kind: t(uploadMessages.kinds[problem.kind]),
          max: format.bytes(problem.max),
        });
    }
  };
}
