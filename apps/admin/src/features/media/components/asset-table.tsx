import type { Asset } from '@commerce/contracts';
import type { ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, StatusBadge, cn } from '../../../shared/ui';
import { missingAlt } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';
import { StatusPill, WarningIcons, useAssetSize } from './asset-badges';
import { dragStart, type AssetViewProps } from './asset-grid';
import { AssetThumb, KindIcon } from './asset-thumb';

/** The list view (§12.1 columns). A plain table: the library pages by "Load more", not the list framework. */
export function AssetTable({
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
  const columns: { id: string; header: string | null; renderCell: (asset: Asset) => ReactNode }[] =
    [
      {
        id: 'select',
        header: null,
        renderCell: (asset) => (
          <Checkbox
            aria-label={t(m.select, { name: asset.name })}
            checked={selected.has(asset.id)}
            onCheckedChange={() => {
              onToggle(asset.id);
            }}
          />
        ),
      },
      {
        id: 'preview',
        header: null,
        renderCell: (asset) => (
          <AssetThumb asset={asset} url={previews.get(asset.id)} className="size-12" />
        ),
      },
      {
        id: 'name',
        header: t(m.name),
        renderCell: (asset) => (
          <div className="flex min-w-0 flex-col">
            <Button
              variant="ghost"
              size="sm"
              className="h-auto justify-start p-0 font-medium hover:bg-transparent hover:underline"
              onClick={() => {
                onFocus(asset.id);
              }}
              onDoubleClick={() => {
                onOpen(asset.id);
              }}
            >
              <span className="truncate">{asset.name}</span>
            </Button>
            <span className="text-muted-fg truncate text-xs">{asset.original_filename ?? ''}</span>
          </div>
        ),
      },
      {
        id: 'kind',
        header: t(m.kind),
        renderCell: (asset) => (
          <span className="flex items-center gap-1.5">
            <KindIcon kind={asset.kind} className="size-3.5" />
            {t(m.kinds[asset.kind])}
          </span>
        ),
      },
      {
        id: 'size',
        header: t(m.dimensionsLabel),
        renderCell: (asset) => <span className="num">{size(asset)}</span>,
      },
      {
        id: 'bytes',
        header: t(m.size),
        renderCell: (asset) => (
          <span className="num">{asset.bytes === null ? '' : format.bytes(asset.bytes)}</span>
        ),
      },
      {
        id: 'folder',
        header: t(m.folder),
        renderCell: (asset) => <span className="truncate">{asset.folder?.path ?? ''}</span>,
      },
      {
        id: 'tags',
        header: t(m.tags),
        renderCell: (asset) => (
          <span className="flex flex-wrap gap-1">
            {asset.tags.slice(0, 3).map((tag) => (
              <StatusBadge key={tag} tone="neutral">
                {tag}
              </StatusBadge>
            ))}
            {asset.tags.length > 3 ? (
              <span className="text-muted-fg num text-xs">
                {t(m.moreTags, { count: asset.tags.length - 3 })}
              </span>
            ) : null}
          </span>
        ),
      },
      {
        id: 'alt',
        header: t(m.alt),
        renderCell: (asset) =>
          missingAlt(asset) ? (
            <StatusBadge tone="warn">{t(m.missingAlt)}</StatusBadge>
          ) : (
            <span className="line-clamp-1">{asset.alt ?? ''}</span>
          ),
      },
      {
        id: 'usage',
        header: t(m.usedIn),
        renderCell: (asset) => <span className="num">{asset.usage_count}</span>,
      },
      {
        id: 'visibility',
        header: t(m.visibilityField),
        renderCell: (asset) => t(m.visibility[asset.visibility]),
      },
      {
        id: 'status',
        header: t(m.statusColumn),
        renderCell: (asset) =>
          asset.status === 'ready' ? <WarningIcons asset={asset} /> : <StatusPill asset={asset} />,
      },
    ];
  return (
    <table aria-label={t(m.assets)} className="w-full text-sm">
      <thead className="bg-panel sticky top-0 z-10">
        <tr className="border-border border-b">
          {columns.map((column) => (
            <th key={column.id} className="text-muted-fg px-3 py-2 text-left text-xs font-medium">
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {assets.map((asset) => (
          <tr
            key={asset.id}
            draggable={draggable}
            onDragStart={(event) => {
              dragStart(event, asset.id, selected);
            }}
            className={cn(
              'border-border hover:bg-row-hover h-14 border-b',
              (selected.has(asset.id) || focused === asset.id) && 'bg-subtle',
            )}
          >
            {columns.map((column) => (
              <td key={column.id} className="max-w-64 px-3 py-1">
                {column.renderCell(asset)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
