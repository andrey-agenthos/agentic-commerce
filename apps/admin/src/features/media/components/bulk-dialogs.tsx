import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetBulkUpdate, assetMove } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select, useFailureToast, useToast } from '../../../shared/ui';
import type { FolderNode } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';
import { refreshAssets } from './delete-dialog';

const ROOT = '__root__';

/** Every folder of the tree, indented by depth, for a folder Select. */
export function folderOptions(
  tree: { user: FolderNode[]; system: FolderNode[] },
  rootLabel: string,
) {
  const options: { value: string; label: string }[] = [{ value: ROOT, label: rootLabel }];
  const walk = (nodes: FolderNode[]) => {
    for (const node of nodes) {
      options.push({ value: node.id, label: node.path_names });
      walk(node.children);
    }
  };
  walk(tree.user);
  walk(tree.system);
  return options;
}

export function folderFromOption(value: string): string | null {
  return value === ROOT ? null : value;
}

async function inBatches(ids: readonly string[], run: (batch: string[]) => Promise<boolean[]>) {
  let ok = 0;
  let failed = 0;
  for (let offset = 0; offset < ids.length; offset += 100) {
    const results = await run(ids.slice(offset, offset + 100));
    ok += results.filter(Boolean).length;
    failed += results.filter((item) => !item).length;
  }
  return { ok, failed };
}

type BulkProps = {
  api: ApiClientOptions;
  ids: readonly string[];
  onClose: (done: boolean) => void;
};

export function MoveDialog({
  api,
  ids,
  tree,
  onClose,
}: BulkProps & { tree: { user: FolderNode[]; system: FolderNode[] } }) {
  const t = useT();
  const toast = useToast();
  const failed = useFailureToast();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState(ROOT);
  const move = useMutation({
    mutationFn: () =>
      inBatches(ids, async (batch) => {
        const answer = await callOperation(api, assetMove, {
          ids: batch,
          folder_id: folderFromOption(target),
        });
        return answer.items.map((item) => item.ok);
      }),
    onSuccess: async (result) => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.bulkDone, result) });
      onClose(true);
    },
    onError: async (error) => {
      failed(error);
      // An earlier batch may have gone through.
      await refreshAssets(queryClient);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.moveTitle, { count: ids.length })}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={move.isPending}
            onClick={() => {
              move.mutate();
            }}
          >
            {t(m.moveConfirm)}
          </Button>
        </>
      }
    >
      <Select
        aria-label={t(m.moveTo)}
        value={target}
        onValueChange={setTarget}
        options={folderOptions(tree, t(m.root))}
      />
    </Dialog>
  );
}

export function parseTags(text: string): string[] {
  return [
    ...new Set(
      text
        .split(',')
        .map((tag) => tag.trim().toLowerCase().replace(/\s+/g, ' '))
        .filter((tag) => tag !== ''),
    ),
  ];
}

export function TagsDialog({ api, ids, mode, onClose }: BulkProps & { mode: 'add' | 'remove' }) {
  const t = useT();
  const toast = useToast();
  const failed = useFailureToast();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const tags = parseTags(text);
  const apply = useMutation({
    mutationFn: () =>
      inBatches(ids, async (batch) => {
        const answer = await callOperation(api, assetBulkUpdate, {
          ids: batch,
          set: mode === 'add' ? { add_tags: tags } : { remove_tags: tags },
        });
        return answer.items.map((item) => item.ok);
      }),
    onSuccess: async (result) => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.bulkDone, result) });
      onClose(true);
    },
    onError: async (error) => {
      failed(error);
      // An earlier batch may have gone through.
      await refreshAssets(queryClient);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(mode === 'add' ? m.tagsAddTitle : m.tagsRemoveTitle, { count: ids.length })}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={tags.length === 0 || apply.isPending}
            onClick={() => {
              apply.mutate();
            }}
          >
            {t(m.tagsApply)}
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t(m.tagsInput)}</span>
        <Input
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </label>
    </Dialog>
  );
}

/** Applies one visibility to the selection; failures (private-only usages) are counted. */
export function useBulkVisibility(api: ApiClientOptions) {
  const t = useT();
  const toast = useToast();
  const failed = useFailureToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ ids, visibility }: { ids: string[]; visibility: 'public' | 'private' }) =>
      inBatches(ids, async (batch) => {
        const answer = await callOperation(api, assetBulkUpdate, {
          ids: batch,
          set: { visibility },
        });
        return answer.items.map((item) => item.ok);
      }),
    onSuccess: async (result) => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.bulkDone, result) });
    },
    onError: async (error) => {
      failed(error);
      // An earlier batch may have gone through.
      await refreshAssets(queryClient);
    },
  });
}
