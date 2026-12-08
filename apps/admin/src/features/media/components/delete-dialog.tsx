import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { assetBulkDelete, assetDelete, type Asset } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, RadioGroup, RadioGroupItem, useToast } from '../../../shared/ui';
import { usagesQuery } from '../api/queries';
import { mediaMessages as m } from '../lib/messages';

const SHOWN_USAGES = 20;

export function refreshAssets(queryClient: ReturnType<typeof useQueryClient>) {
  return queryClient.invalidateQueries({
    predicate: (query) => /^asset(_folder)?\./.test(String(query.queryKey[0])),
  });
}

function errorCode(error: unknown): string {
  return error instanceof ApiRequestError ? (error.code ?? String(error.status)) : 'INTERNAL';
}

type DeleteDialogProps = {
  api: ApiClientOptions;
  assets: readonly Asset[];
  trashDays: number;
  onClose: (deleted: boolean) => void;
};

/** §12.6: one asset (with its usages) or a selection (unused to trash, a choice for the rest). */
export function DeleteDialog(props: DeleteDialogProps) {
  const [only] = props.assets;
  return props.assets.length === 1 && only ? (
    <SingleDelete {...props} asset={only} />
  ) : (
    <BulkDelete {...props} />
  );
}

function UsagePolicy({
  value,
  onChange,
  detachDisabled,
}: {
  value: 'block' | 'detach';
  onChange: (value: 'block' | 'detach') => void;
  detachDisabled: boolean;
}) {
  const t = useT();
  return (
    <RadioGroup
      value={value}
      onValueChange={(next) => {
        onChange(next as 'block' | 'detach');
      }}
      className="flex flex-col gap-2 text-sm"
    >
      <label className="flex items-center gap-2">
        <RadioGroupItem value="block" />
        {t(m.deleteKeep)}
      </label>
      <label className="flex items-center gap-2">
        <RadioGroupItem value="detach" disabled={detachDisabled} />
        {t(m.deleteDetach)}
      </label>
      {detachDisabled ? <p className="text-muted-fg text-xs">{t(m.deleteNotDetachable)}</p> : null}
    </RadioGroup>
  );
}

function SingleDelete({ api, asset, trashDays, onClose }: DeleteDialogProps & { asset: Asset }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const used = asset.usage_count > 0;
  const usages = useQuery({ ...usagesQuery(api, asset.id), enabled: used });
  const [policy, setPolicy] = useState<'block' | 'detach'>('block');
  const items = usages.data?.items ?? [];
  const total = usages.data?.total ?? asset.usage_count;
  const detachDisabled = items.some((usage) => !usage.detachable);
  const remove = useMutation({
    mutationFn: () =>
      callOperation(api, assetDelete, {
        id: asset.id,
        ...(used ? { on_usage: 'detach' as const } : {}),
      }),
    onSuccess: async () => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.deleted, { name: asset.name }) });
      onClose(true);
    },
  });
  const blocked = used && policy === 'block';
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.deleteTitle, { name: asset.name })}
      footer={
        <>
          <Button
            // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: destructive confirms focus the safe button
            autoFocus
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.cancel)}
          </Button>
          <Button
            variant="danger"
            disabled={blocked || remove.isPending}
            onClick={() => {
              remove.mutate();
            }}
          >
            {used ? t(m.deleteDetachButton, { count: total }) : t(m.deleteMoveToTrash)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {used ? (
          <>
            <p className="font-medium">{t(m.deleteUsedIn, { count: total })}</p>
            <ul className="border-border max-h-48 overflow-auto rounded border">
              {items.slice(0, SHOWN_USAGES).map((usage) => (
                <li key={usage.id} className="border-border border-b px-2 py-1 last:border-b-0">
                  <span className="font-medium">{usage.entity_label ?? usage.entity_id}</span>
                  <span className="text-muted-fg ml-2 text-xs">{usage.field}</span>
                </li>
              ))}
            </ul>
            {total > SHOWN_USAGES ? (
              <p className="text-muted-fg text-xs">
                {t(m.deleteAndMore, { count: total - SHOWN_USAGES })}
              </p>
            ) : null}
            <UsagePolicy value={policy} onChange={setPolicy} detachDisabled={detachDisabled} />
          </>
        ) : (
          <p>{t(m.deleteUnused, { name: asset.name, days: trashDays })}</p>
        )}
        {remove.isError ? (
          <p role="alert" className="text-bad-fg">
            {t(m.deleteFailed, { code: errorCode(remove.error) })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function BulkDelete({ api, assets, onClose }: DeleteDialogProps) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const used = assets.filter((asset) => asset.usage_count > 0);
  const [policy, setPolicy] = useState<'block' | 'detach'>('block');
  const remove = useMutation({
    mutationFn: async () => {
      const ids = (policy === 'detach' ? assets : assets.filter((a) => a.usage_count === 0)).map(
        (asset) => asset.id,
      );
      let ok = 0;
      let failed = 0;
      for (let offset = 0; offset < ids.length; offset += 100) {
        const answer = await callOperation(api, assetBulkDelete, {
          ids: ids.slice(offset, offset + 100),
          on_usage: policy,
        });
        ok += answer.items.filter((item) => item.ok).length;
        failed += answer.items.filter((item) => !item.ok).length;
      }
      return { ok, failed };
    },
    onSuccess: async (result) => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.bulkDone, result) });
      onClose(true);
    },
  });
  const nothing = policy === 'block' && used.length === assets.length;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.bulkDeleteTitle, { count: assets.length })}
      footer={
        <>
          <Button
            // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: destructive confirms focus the safe button
            autoFocus
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.cancel)}
          </Button>
          <Button
            variant="danger"
            disabled={nothing || remove.isPending}
            onClick={() => {
              remove.mutate();
            }}
          >
            {t(m.bulkDelete)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>{t(m.bulkDeleteSummary, { unused: assets.length - used.length, used: used.length })}</p>
        {used.length > 0 ? (
          <UsagePolicy value={policy} onChange={setPolicy} detachDisabled={false} />
        ) : null}
        {remove.isError ? (
          <p role="alert" className="text-bad-fg">
            {t(m.deleteFailed, { code: errorCode(remove.error) })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
