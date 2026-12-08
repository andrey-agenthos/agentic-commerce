import type { ApiClientOptions } from '@commerce/api-client';
import type { Asset } from '@commerce/contracts';
import { X } from 'lucide-react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { mediaMessages as m } from '../lib/messages';
import { StatusPill, useAssetSize } from './asset-badges';
import { AssetForm } from './asset-form';
import { AssetThumb } from './asset-thumb';

type AssetDrawerProps = {
  api: ApiClientOptions;
  asset: Asset;
  preview: string | undefined;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onOpen: () => void;
  onDelete: () => void;
};

/** The right pane of the library (§12.1, 420 px): the condensed detail of one asset. */
export function AssetDrawer({
  api,
  asset,
  preview,
  canWrite,
  canDelete,
  onClose,
  onOpen,
  onDelete,
}: AssetDrawerProps) {
  const t = useT();
  const format = useFormat();
  const size = useAssetSize();
  return (
    <aside
      aria-label={t(m.details)}
      className="border-border flex w-[26.25rem] shrink-0 flex-col gap-3 overflow-auto border-l p-4"
    >
      <div className="flex items-start gap-2">
        <h2 className="min-w-0 flex-1 text-sm font-semibold break-words">{asset.name}</h2>
        <Button size="icon" variant="ghost" aria-label={t(m.closeDrawer)} onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>
      <AssetThumb asset={asset} url={preview} className="aspect-[4/3] w-full" />
      <StatusPill asset={asset} />
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted-fg">{t(m.kind)}</dt>
        <dd>{t(m.kinds[asset.kind])}</dd>
        <dt className="text-muted-fg">{t(m.dimensionsLabel)}</dt>
        <dd className="num">{size(asset)}</dd>
        <dt className="text-muted-fg">{t(m.size)}</dt>
        <dd className="num">{asset.bytes === null ? '' : format.bytes(asset.bytes)}</dd>
        <dt className="text-muted-fg">{t(m.usedIn)}</dt>
        <dd className="num">{t(m.usedCount, { count: asset.usage_count })}</dd>
      </dl>
      <AssetForm
        key={`${asset.id}:${String(asset.version)}`}
        api={api}
        asset={asset}
        canWrite={asset.deleted_at === null ? canWrite : false}
        compact
      />
      <div className="border-border mt-auto flex gap-2 border-t pt-3">
        <Button onClick={onOpen}>{t(m.openDetail)}</Button>
        {canDelete && asset.deleted_at === null ? (
          <Button variant="danger-outline" className="ml-auto" onClick={onDelete}>
            {t(m.bulkDelete)}
          </Button>
        ) : null}
      </div>
    </aside>
  );
}
