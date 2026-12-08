import type { Asset } from '@commerce/contracts';
import type { DragEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, cn } from '../../../shared/ui';
import { mediaMessages as m } from '../lib/messages';
import { StatusPill, WarningIcons, useAssetSize } from './asset-badges';
import { AssetThumb, KindIcon } from './asset-thumb';
import { ASSET_DRAG_TYPE } from './folder-tree';

export type AssetViewProps = {
  assets: readonly Asset[];
  previews: Map<string, string>;
  selected: ReadonlySet<string>;
  /** The asset open in the drawer. */
  focused: string | undefined;
  onToggle: (id: string) => void;
  onFocus: (id: string) => void;
  onOpen: (id: string) => void;
  draggable: boolean;
};

export function dragStart(event: DragEvent, id: string, selected: ReadonlySet<string>): void {
  // Dragging a selected card moves the whole selection (§12.1 drag & drop).
  const ids = selected.has(id) ? [...selected] : [id];
  event.dataTransfer.setData(ASSET_DRAG_TYPE, ids.join(','));
  event.dataTransfer.effectAllowed = 'move';
}

/** The grid view (§12.1): square cards with kind, status and warning badges. */
export function AssetGrid({
  assets,
  previews,
  selected,
  focused,
  onToggle,
  onFocus,
  onOpen,
  draggable,
}: AssetViewProps) {
  const t = useT();
  const format = useFormat();
  const size = useAssetSize();
  return (
    <ul
      aria-label={t(m.assets)}
      className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 p-4"
    >
      {assets.map((asset) => {
        const isSelected = selected.has(asset.id);
        return (
          <li
            key={asset.id}
            draggable={draggable}
            onDragStart={(event) => {
              dragStart(event, asset.id, selected);
            }}
            className={cn(
              'group border-border relative flex flex-col gap-1 rounded-lg border p-1.5',
              (isSelected || focused === asset.id) && 'glow-selected border-accent',
            )}
          >
            <Checkbox
              aria-label={t(m.select, { name: asset.name })}
              checked={isSelected}
              onCheckedChange={() => {
                onToggle(asset.id);
              }}
              className={cn(
                'bg-bg absolute top-2.5 left-2.5 z-10',
                !isSelected && 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100',
              )}
            />
            <Button
              variant="ghost"
              className="flex h-auto flex-col items-stretch gap-1 p-0 text-left font-normal hover:bg-transparent"
              aria-label={asset.name}
              onClick={() => {
                onFocus(asset.id);
              }}
              onDoubleClick={() => {
                onOpen(asset.id);
              }}
            >
              <AssetThumb asset={asset} url={previews.get(asset.id)} className="aspect-square" />
            </Button>
            <div className="absolute top-2.5 right-2.5 flex flex-col items-end gap-1">
              <StatusPill asset={asset} />
            </div>
            <div className="flex items-center gap-1.5 px-0.5">
              <KindIcon kind={asset.kind} className="text-muted-fg size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate text-xs font-medium">{asset.name}</span>
              <WarningIcons asset={asset} />
            </div>
            <div className="text-muted-fg num flex justify-between px-0.5 text-[11px]">
              <span>{size(asset)}</span>
              <span>{asset.bytes === null ? '' : format.bytes(asset.bytes)}</span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
