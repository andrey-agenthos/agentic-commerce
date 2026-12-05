import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { uiI18nBootstrap } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useI18n } from './i18n-provider';

const BOOTSTRAP_STALE_MS = 60_000;

function bootstrapQuery(api: ApiClientOptions, environmentId: string) {
  return operationQueryOptions({ ...api, environmentId }, uiI18nBootstrap, {});
}

/**
 * Keeps the runtime on the language `ui_i18n.bootstrap` resolves for the signed-in user (F26 §8.1).
 * Renders nothing. Until the language arrives, or when the call fails, the UI stays English.
 */
export function LanguageSync({
  api,
  environmentId,
}: {
  api: ApiClientOptions;
  environmentId: string;
}) {
  const { runtime } = useI18n();
  const { data } = useQuery({
    ...bootstrapQuery(api, environmentId),
    staleTime: BOOTSTRAP_STALE_MS,
    retry: false,
  });
  useEffect(() => {
    // Synchronizes the runtime with a server-resolved language (external system, 05 §2).
    if (runtime && data && !runtime.isCurrent(data)) {
      runtime.apply(data).catch((error: unknown) => {
        console.warn('i18n: could not apply the language', error);
      });
    }
  }, [runtime, data]);
  return null;
}

/**
 * The user menu's language switch (AC-F26-03): fetches the bootstrap of `locale`, then swaps the
 * runtime in place. Open forms keep their values. The choice is saved with F26.5.
 */
export function useSwitchLanguage(api: ApiClientOptions, environmentId: string) {
  const { runtime } = useI18n();
  const queryClient = useQueryClient();
  return async (locale: string): Promise<void> => {
    if (!runtime) return;
    const bootstrap = await callOperation({ ...api, environmentId }, uiI18nBootstrap, { locale });
    await runtime.apply(bootstrap);
    // The sync above compares with the cached answer; make the choice the cached one.
    queryClient.setQueryData(bootstrapQuery(api, environmentId).queryKey, bootstrap);
  };
}
