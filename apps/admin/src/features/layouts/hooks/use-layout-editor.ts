import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  storefrontLayoutAddSection,
  storefrontLayoutDiscardDraft,
  storefrontLayoutMoveSection,
  storefrontLayoutPublish,
  storefrontLayoutRemoveSection,
  storefrontLayoutRestoreRevision,
  storefrontLayoutSetSectionLayout,
  storefrontLayoutSetSlotBlock,
  storefrontLayoutUpdate,
  type LayoutWriteResult,
  type StorefrontLayout,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { useFailureToast, useToast } from '../../../shared/ui';
import { layoutQuery, refreshLayouts, type Client } from '../api/queries';
import {
  applyEdits,
  documentOf,
  keepKnown,
  withEdit,
  type BlockNode,
  type Edits,
  type SectionNode,
} from '../lib/draft';
import { layoutsMessages as m } from '../lib/messages';
import { NO_PROBLEMS, problemsOf, withoutField, type SaveProblems } from '../lib/problems';

const isConflict = (error: unknown) =>
  error instanceof ApiRequestError && error.code === 'CONFLICT';

/**
 * The state of the form editor (F27 §12.3). Structure changes are saved at once; field values wait
 * in the page until Save draft writes them together, and survive structure changes and conflicts.
 */
export function useLayoutEditor(client: Client, layout: StorefrontLayout) {
  const t = useT();
  const toast = useToast();
  const failureToast = useFailureToast();
  const queryClient = useQueryClient();
  const [stored, setEdits] = useState<Edits>({});
  const [problems, setProblems] = useState<SaveProblems>(NO_PROBLEMS);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  // Changes when the values under the inputs are replaced; rich texts read theirs only on mount.
  const [generation, setGeneration] = useState(0);
  const renew = () => {
    setGeneration((current) => current + 1);
  };

  const doc = documentOf(layout);
  // Values of sections and blocks that are gone from the draft have nowhere to go.
  const edits = keepKnown(stored, doc);
  const dirty = Object.keys(edits).length > 0;
  const versioned = { id: layout.id, expected_version: layout.version };

  const reset = () => {
    setEdits({});
    setProblems(NO_PROBLEMS);
  };

  /** Shows the draft the server answered with; the rest of what is on screen is read again. */
  const accept = async (next: StorefrontLayout) => {
    queryClient.setQueryData(layoutQuery(client, layout.id).queryKey, next);
    await refreshLayouts(queryClient);
  };

  /** Runs one write; a conflict loads the current draft under the unsaved values. */
  const run = async <R>(
    write: () => Promise<R>,
    onError: (error: unknown) => void,
  ): Promise<R | undefined> => {
    setBusy(true);
    let result: R | undefined;
    try {
      result = await write();
      setConflict(false);
    } catch (error) {
      if (isConflict(error)) {
        await refreshLayouts(queryClient);
        setConflict(true);
        renew();
      } else onError(error);
    }
    setBusy(false);
    return result;
  };

  /** A structure change: saved at once, the unsaved values stay. */
  const structure = (write: () => Promise<LayoutWriteResult>) =>
    run(async () => {
      const result = await write();
      await accept(result.layout);
      return result;
    }, failureToast);

  /** Replaces the draft with another one (discard, restore); the unsaved values go with it. */
  const replace = (write: () => Promise<StorefrontLayout>, message: string) =>
    run(async () => {
      const next = await write();
      reset();
      await accept(next);
      renew();
      toast.show({ message });
    }, failureToast);

  /** Writes the whole document at once. Returns the saved layout, or nothing after a failure. */
  const store = async (): Promise<StorefrontLayout | undefined> => {
    if (!dirty) return layout;
    const next = applyEdits(doc, edits);
    return run(
      async () => {
        const result = await callOperation(client, storefrontLayoutUpdate, {
          ...versioned,
          draft_document: { ...next },
        });
        reset();
        await accept(result.layout);
        return result.layout;
      },
      (error) => {
        setProblems(problemsOf(error, next, t(m.editor.failed)));
      },
    );
  };

  return {
    doc,
    edits,
    dirty,
    busy,
    conflict,
    problems,
    generation,
    setField: (node: BlockNode | SectionNode, key: string, value: unknown) => {
      // The updater reads the latest edits: an image fills in its description a moment later.
      setEdits((current) => withEdit(current, node, key, value));
      setProblems((current) => withoutField(current, node.id, key));
    },
    reset: () => {
      reset();
      setConflict(false);
      renew();
    },
    save: async () => {
      if (await store()) toast.show({ message: t(m.editor.saved) });
    },
    publish: async () => {
      const saved = await store();
      if (!saved) return;
      const done = await run(
        () =>
          callOperation(client, storefrontLayoutPublish, {
            id: saved.id,
            expected_version: saved.version,
          }),
        (error) => {
          if (error instanceof ApiRequestError && error.status === 422) {
            setProblems(problemsOf(error, documentOf(saved), t(m.editor.failed)));
            toast.show({ message: t(m.editor.publishBlocked) });
          } else failureToast(error);
        },
      );
      if (!done) return;
      await accept(done.layout);
      toast.show({ message: t(m.editor.published) });
    },
    discardDraft: () =>
      replace(
        () => callOperation(client, storefrontLayoutDiscardDraft, versioned),
        t(m.editor.discarded),
      ),
    restore: (revision: { id: string; number: number }) =>
      replace(
        async () =>
          (
            await callOperation(client, storefrontLayoutRestoreRevision, {
              ...versioned,
              revision_id: revision.id,
            })
          ).layout,
        t(m.revisions.restored, { number: revision.number }),
      ),
    addSection: (zone: string, type: string) =>
      structure(() =>
        callOperation(client, storefrontLayoutAddSection, { ...versioned, zone, type }),
      ),
    moveSection: (nodeId: string, zone: string, position: number) =>
      structure(() =>
        callOperation(client, storefrontLayoutMoveSection, {
          ...versioned,
          node_id: nodeId,
          zone,
          position,
        }),
      ),
    /** Removes a section, or an unplaced block. */
    removeNode: (nodeId: string) =>
      structure(() =>
        callOperation(client, storefrontLayoutRemoveSection, { ...versioned, node_id: nodeId }),
      ),
    setArrangement: (nodeId: string, option: string, variant: string | null) =>
      structure(() =>
        callOperation(client, storefrontLayoutSetSectionLayout, {
          ...versioned,
          node_id: nodeId,
          layout: option,
          variant,
        }),
      ),
    /** Another block type in a slot, an unplaced block, or nothing. */
    setSlot: (
      sectionId: string,
      slot: string,
      content: { type: string | null } | { unplaced_node_id: string },
    ) =>
      structure(() =>
        callOperation(client, storefrontLayoutSetSlotBlock, {
          ...versioned,
          section_node_id: sectionId,
          slot,
          ...content,
        }),
      ),
  };
}

export type LayoutEditor = ReturnType<typeof useLayoutEditor>;
