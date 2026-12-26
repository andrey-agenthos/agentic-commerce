import { ApiRequestError } from '@commerce/api-client';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { useEffect, useEffectEvent, useRef } from 'react';
import { useT } from '../../shared/i18n';
import { useToast } from '../../shared/ui';
import { shellMessages } from '../messages';
import { isTransient } from '../query-client';

/** Failures this close together are one outage and get one notice. */
const QUIET_MS = 10_000;

/** Pages for people without a session: a 401 there is their own message to show. */
const PUBLIC =
  /^\/(sign-in|forgot-password|reset-password|verify-email|invitations|ownership)(\/|$)/;

function isMissing(query: Query): boolean {
  return query.state.status === 'error' && query.state.data === undefined && query.isActive();
}

/**
 * Tells the user that a part of the page is missing because its request failed (F25 §12.11), so a
 * list that did not load is not read as an empty one, and that the session has ended.
 */
export function LoadFailureNotice() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const lastShown = useRef({ load: 0, session: 0 });

  const isQuiet = (kind: 'load' | 'session') => {
    const now = Date.now();
    if (now - lastShown.current[kind] < QUIET_MS) return true;
    lastShown.current[kind] = now;
    return false;
  };
  const onFailure = useEffectEvent((error: unknown, query?: Query) => {
    const signedOut = error instanceof ApiRequestError && error.code === 'UNAUTHENTICATED';
    if (signedOut) {
      // A loader's refusal has its own way to the sign-in page (`RouteError`).
      if (query && !query.isActive()) return;
      const { pathname, search } = window.location;
      if (PUBLIC.test(pathname) || isQuiet('session')) return;
      toast.show({
        message: t(shellMessages.errors.sessionEnded),
        durationMs: 60_000,
        action: {
          label: t(shellMessages.errors.signIn),
          onSelect: () => {
            window.location.assign(`/sign-in?redirect=${encodeURIComponent(pathname + search)}`);
          },
        },
      });
      return;
    }
    if (!query || !isTransient(error) || !isMissing(query) || isQuiet('load')) return;
    toast.show({
      message: t(shellMessages.errors.partMissing),
      durationMs: 30_000,
      action: {
        label: t(shellMessages.errors.retry),
        onSelect: () => {
          lastShown.current.load = 0;
          void queryClient.refetchQueries({ predicate: isMissing });
        },
      },
    });
  });

  // Synchronizes with the query cache, which lives outside React.
  useEffect(() => {
    const offQueries = queryClient.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') {
        onFailure(event.action.error, event.query);
      }
    });
    const offMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'error') onFailure(event.action.error);
    });
    return () => {
      offQueries();
      offMutations();
    };
  }, [queryClient]);
  return null;
}
