import type { ApiClientOptions } from '@commerce/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { UploadQueue, type UploadItem } from './queue';

const QueueContext = createContext<UploadQueue | null>(null);

type UploadQueueProviderProps = {
  api: ApiClientOptions;
  children: ReactNode;
  /** Tests shorten the processing poll. */
  pollMs?: number;
};

/** Operations whose answers change when an upload lands. */
const REFRESHED = /^(asset\.|asset_folder\.|asset-picker)/;

/**
 * One upload queue per environment, mounted by the store shell so uploads survive navigation
 * (F09 §12.3). Key it on the environment id: a queue never sends into another environment.
 */
export function UploadQueueProvider({ api, children, pollMs }: UploadQueueProviderProps) {
  const queryClient = useQueryClient();
  const [queue] = useState(
    () =>
      new UploadQueue({
        api,
        ...(pollMs === undefined ? {} : { pollMs }),
        onSettled: () => {
          void queryClient.invalidateQueries({
            predicate: (query) => REFRESHED.test(String(query.queryKey[0])),
          });
        },
      }),
  );
  useEffect(() => {
    // Synchronizes with the browser: warn before the tab closes while bytes still move (§12.3).
    const warn = (event: BeforeUnloadEvent) => {
      if (!queue.pending) return;
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [queue]);
  return <QueueContext value={queue}>{children}</QueueContext>;
}

/** The queue, or null outside a store dashboard (the picker then offers no upload). */
export function useUploadQueue(): UploadQueue | null {
  return useContext(QueueContext);
}

const NONE: readonly UploadItem[] = [];
const noop = () => () => undefined;

/** The rows of the queue, re-rendered on every change. */
export function useUploads(): readonly UploadItem[] {
  const queue = useUploadQueue();
  return useSyncExternalStore(
    queue ? queue.subscribe : noop,
    queue ? queue.getSnapshot : () => NONE,
  );
}
