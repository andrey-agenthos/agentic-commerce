import type { Asset } from '@commerce/contracts';
import type { ReactNode } from 'react';
import { AlertTriangle, CalendarClock, Lock, ShieldAlert } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { StatusBadge, Tooltip } from '../../../shared/ui';
import { clockDuration, missingAlt } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';

/** `4032×3024`, `1:24` or `12 pages`: the size column and card line (§12.1). */
export function useAssetSize(): (asset: Asset) => string {
  const t = useT();
  return (asset) => {
    if (asset.duration_ms !== null && (asset.kind === 'video' || asset.kind === 'audio')) {
      return clockDuration(asset.duration_ms);
    }
    if (asset.page_count !== null) return t(m.pages, { count: asset.page_count });
    if (asset.width !== null && asset.height !== null) {
      return t(m.dimensions, { width: asset.width, height: asset.height });
    }
    return '';
  };
}

export function StatusPill({ asset }: { asset: Asset }) {
  const t = useT();
  if (asset.status === 'ready') return null;
  const tone =
    asset.status === 'failed' || asset.status === 'quarantined'
      ? 'bad'
      : asset.status === 'processing'
        ? 'info'
        : 'neutral';
  return (
    <StatusBadge tone={tone}>
      {asset.status === 'quarantined' ? <ShieldAlert className="size-3" /> : null}
      {t(m.statuses[asset.status])}
    </StatusBadge>
  );
}

/** Missing alt, license expiring and private, as icons with their tooltip (§12.1 cards). */
export function WarningIcons({ asset }: { asset: Asset }) {
  const t = useT();
  const warnings: { key: string; label: string; icon: ReactNode }[] = [];
  if (missingAlt(asset)) {
    warnings.push({
      key: 'alt',
      label: t(m.missingAlt),
      icon: <AlertTriangle className="text-warn-fg size-3.5" />,
    });
  }
  if (asset.license.status === 'expiring' || asset.license.status === 'expired') {
    warnings.push({
      key: 'license',
      label: t(asset.license.status === 'expired' ? m.licenseExpired : m.licenseExpiring),
      icon: <CalendarClock className="text-warn-fg size-3.5" />,
    });
  }
  if (asset.visibility === 'private') {
    warnings.push({
      key: 'private',
      label: t(m.privateBadge),
      icon: <Lock className="size-3.5" />,
    });
  }
  if (warnings.length === 0) return null;
  return (
    <span className="flex items-center gap-1">
      {warnings.map((warning) => (
        <Tooltip key={warning.key} content={warning.label}>
          <span role="img" aria-label={warning.label}>
            {warning.icon}
          </span>
        </Tooltip>
      ))}
    </span>
  );
}
