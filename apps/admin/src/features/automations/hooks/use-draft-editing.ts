import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyDraftSave,
  journeyUpdate,
  type JourneyGraph,
  type JourneyVersion,
} from '@commerce/contracts';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { automationQuery, draftQuery } from '../api/queries';
import { EMPTY_HISTORY, record, redo, undo, type CanvasDocument } from '../lib/history';

export type DraftChange = Partial<
  Pick<
    JourneyVersion,
    'graph' | 're_entry_policy' | 're_entry_cooldown_seconds' | 'exit_conditions'
  >
>;

type Options = {
  client: ApiClientOptions;
  environmentId: string;
  journeyId: string;
  /** The draft as the cache has it: saved, or about to be. */
  version: JourneyVersion | null;
  layout: CanvasDocument['layout'];
  onError: (error: unknown) => void;
};

/**
 * Saving the canvas: every change shows at once, is written to the query cache and sent in the
 * order it was made, and can be taken back. Steps go to the draft (`journey.draft_save`); where
 * the cards stand goes to the automation (`journey.update`), so moving them is no new version.
 */
export function useDraftEditing(options: Options) {
  const { client, environmentId, journeyId, version, layout, onError } = options;
  const queryClient = useQueryClient();
  const target = { ...client, environmentId };
  const draftKey = draftQuery(client, environmentId, journeyId).queryKey;
  const journeyKey = automationQuery(client, environmentId, journeyId).queryKey;
  const draftSaves = ['journey-draft-save', environmentId, journeyId];
  const layoutSaves = ['journey-layout-save', environmentId, journeyId];
  const [history, setHistory] = useState(EMPTY_HISTORY);
  // The version the server has; the one on screen may be ahead of it while saves wait in line.
  const expected = useRef(0);
  const failed = (error: unknown) => {
    setHistory(EMPTY_HISTORY);
    onError(error);
    void queryClient.invalidateQueries();
  };

  const saveDraft = useMutation({
    mutationKey: draftSaves,
    scope: { id: draftSaves.join(':') },
    mutationFn: (change: DraftChange) =>
      callOperation(target, journeyDraftSave, {
        id: journeyId,
        ...change,
        expected_version: expected.current,
      }),
    onSuccess: async (saved) => {
      expected.current = saved.version;
      // A save still waiting would be overwritten on screen by this older answer.
      if (queryClient.isMutating({ mutationKey: draftSaves }) > 1) return;
      queryClient.setQueryData(draftKey, saved);
      await queryClient.invalidateQueries();
    },
    onError: failed,
  });
  const saveLayout = useMutation({
    mutationKey: layoutSaves,
    scope: { id: layoutSaves.join(':') },
    mutationFn: (next: CanvasDocument['layout']) =>
      callOperation(target, journeyUpdate, { id: journeyId, layout: next }),
    onSuccess: async () => {
      if (queryClient.isMutating({ mutationKey: layoutSaves }) > 1) return;
      await queryClient.invalidateQueries({ queryKey: journeyKey });
    },
    onError: failed,
  });
  const saving = useIsMutating({ mutationKey: draftSaves }) > 0;

  const save = (change: DraftChange) => {
    if (!version) return;
    if (queryClient.isMutating({ mutationKey: draftSaves }) === 0) {
      expected.current = version.version;
    }
    void queryClient.cancelQueries({ queryKey: draftKey });
    queryClient.setQueryData(draftKey, (old) => (old ? { ...old, ...change } : old));
    saveDraft.mutate(change);
  };
  const place = (next: CanvasDocument['layout']) => {
    void queryClient.cancelQueries({ queryKey: journeyKey });
    queryClient.setQueryData(journeyKey, (old) => (old ? { ...old, layout: next } : old));
    saveLayout.mutate(next);
  };

  const current = (): CanvasDocument | null => (version ? { graph: version.graph, layout } : null);
  const apply = (from: CanvasDocument, to: CanvasDocument) => {
    if (to.graph !== from.graph) save({ graph: to.graph });
    if (to.layout !== from.layout) place(to.layout);
  };
  const travel = (step: typeof undo) => {
    const now = current();
    const found = now ? step(history, now) : null;
    if (!now || !found) return;
    setHistory(found.history);
    apply(now, found.document);
  };

  return {
    /** A change on the canvas. */
    edit: (change: { graph?: JourneyGraph; layout?: CanvasDocument['layout'] }) => {
      const now = current();
      if (!now) return;
      const next = { ...now, ...change };
      setHistory(record(history, now));
      apply(now, next);
    },
    /** A change of the automation's settings: saved the same way, not part of undo. */
    save,
    undo: () => {
      travel(undo);
    },
    redo: () => {
      travel(redo);
    },
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    /** The steps were replaced from outside the canvas (the setup form). */
    forget: () => {
      setHistory(EMPTY_HISTORY);
    },
    saving,
  };
}
