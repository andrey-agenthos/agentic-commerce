import type { EnvironmentType } from '@commerce/contracts';
import { useT } from '../../shared/i18n';
import { shellMessages } from '../messages';

const TONE: Record<Exclude<EnvironmentType, 'production'>, string> = {
  staging: 'bg-warn-bg text-warn-fg border-warn-dot',
  development: 'bg-info-bg text-info-fg border-info-dot',
  sandbox: 'bg-sandbox-bg text-sandbox-fg border-sandbox-dot',
};

type EnvironmentBannerProps = {
  type: Exclude<EnvironmentType, 'production'>;
  dataMayBeReset: boolean;
  onSwitchToProduction: (() => void) | null;
};

/** Full width, 32 px, always visible: it cannot be dismissed (BR-F25-05). */
export function EnvironmentBanner({
  type,
  dataMayBeReset,
  onSwitchToProduction,
}: EnvironmentBannerProps) {
  const t = useT();
  return (
    <div
      role="status"
      className={`flex h-8 items-center justify-center gap-2 border-b px-3 text-xs font-medium ${TONE[type]}`}
    >
      <span>
        {t(shellMessages.banner.text, { type: t(shellMessages.env[type]) })}
        {dataMayBeReset ? ` ${t(shellMessages.banner.sandboxReset)}` : ''}
      </span>
      {onSwitchToProduction ? (
        <button type="button" className="underline" onClick={onSwitchToProduction}>
          {t(shellMessages.banner.switchToProduction)}
        </button>
      ) : null}
    </div>
  );
}
