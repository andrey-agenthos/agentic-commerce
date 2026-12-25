import { callOperation } from '@commerce/api-client';
import { categoryMove, categoryUpdate, type CategoryNode } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { useToast } from '../../../shared/ui';
import { categoryTreeQuery } from '../api/queries';
import { problemText } from '../lib/errors';
import { categoryMessages as m } from '../lib/messages';
import { withMove, type Move } from '../lib/tree';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** The API client of the environment and what the user may do with categories. */
export function useCategoryAccess() {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const allowed = (permission: string) => can(dashboard.permissions, permission);
  return {
    client: { ...api, environmentId },
    environmentId,
    dashboard,
    allowed,
    canWrite: allowed('categories:write'),
    canDelete: allowed('categories:delete'),
  };
}

export type MoveRequest = { moves: readonly Move[]; undo: readonly Move[]; names: string[] };

/** Changes of the tree. A move shows at once and goes back when the API refuses it (§12.1.1). */
export function useTreeActions() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { client, environmentId } = useCategoryAccess();
  const { queryKey } = categoryTreeQuery(client, environmentId);

  async function send(moves: readonly Move[], createRedirects: boolean) {
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, (tree) =>
      tree
        ? {
            ...tree,
            items: moves.reduce<CategoryNode[]>((items, move) => withMove(items, move), tree.items),
          }
        : tree,
    );
    try {
      // One after the other: every position counts on the move before it.
      for (const move of moves) {
        await callOperation(client, categoryMove, {
          id: move.id,
          parent_id: move.parentId,
          position: move.index,
          create_redirects: createRedirects,
        });
      }
      return null;
    } catch (error) {
      return problemText(error, t(m.move.failed));
    } finally {
      await queryClient.invalidateQueries();
    }
  }

  async function move(request: MoveRequest, createRedirects = true): Promise<void> {
    if (request.moves.length === 0) return;
    const problem = await send(request.moves, createRedirects);
    if (problem !== null) {
      toast.show({ message: problem });
      return;
    }
    const [name] = request.names;
    toast.show({
      message:
        request.names.length === 1 && name !== undefined
          ? t(m.move.done, { name })
          : t(m.move.doneMany, { count: request.names.length }),
      action: {
        label: t(m.move.undo),
        onSelect: () => {
          void send(request.undo, createRedirects).then((failed) => {
            if (failed !== null) toast.show({ message: failed });
          });
        },
      },
      durationMs: 10_000,
    });
  }

  async function setVisible(ids: readonly string[], isVisible: boolean): Promise<void> {
    const failures: unknown[] = [];
    for (const id of ids) {
      try {
        await callOperation(client, categoryUpdate, { id, is_visible: isVisible });
      } catch (error) {
        failures.push(error);
      }
    }
    await queryClient.invalidateQueries();
    if (failures.length > 0) {
      toast.show({
        message: t(m.bulk.failed, {
          failed: failures.length,
          count: ids.length,
          message: problemText(failures[0], ''),
        }),
      });
    }
  }

  return { move, setVisible };
}
