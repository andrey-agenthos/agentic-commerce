import type { Asset } from '@commerce/contracts';
import {
  Box,
  File,
  FileText,
  Film,
  Image as ImageIcon,
  Lock,
  Music,
  RotateCw,
  MonitorPlay,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { cn } from '../../../shared/ui';

const KIND_ICON: Record<Asset['kind'], ComponentType<{ className?: string }>> = {
  image: ImageIcon,
  video: Film,
  external_video: MonitorPlay,
  audio: Music,
  document: FileText,
  model_3d: Box,
  spin_360: RotateCw,
  other: File,
};

export function KindIcon({ kind, className }: { kind: Asset['kind']; className?: string }) {
  const Icon = KIND_ICON[kind];
  return <Icon className={className ?? 'size-4'} />;
}

type AssetThumbProps = {
  asset: Asset;
  /** The `admin_grid` URL from `asset.preview_urls`, when there is one. */
  url: string | undefined;
  className?: string;
};

/**
 * The preview tile (§12.1): the delivery preview on the light tile, the blur placeholder while it
 * loads or when there is none, else the kind's icon. Decorative: the card carries the name.
 */
export function AssetThumb({ asset, url, className }: AssetThumbProps) {
  const placeholder = asset.placeholder.lqip_data_uri ?? undefined;
  const source = url ?? placeholder;
  return (
    <span
      className={cn(
        'bg-subtle relative flex items-center justify-center overflow-hidden rounded',
        className,
      )}
      style={placeholder && url ? { backgroundImage: `url(${placeholder})` } : undefined}
    >
      {source === undefined ? (
        <KindIcon kind={asset.kind} className="text-muted-fg size-6" />
      ) : (
        <img
          src={source}
          alt=""
          loading="lazy"
          className="size-full object-contain mix-blend-multiply"
        />
      )}
      {asset.visibility === 'private' && source === undefined ? (
        <Lock className="text-muted-fg absolute top-1 right-1 size-3" />
      ) : null}
    </span>
  );
}
