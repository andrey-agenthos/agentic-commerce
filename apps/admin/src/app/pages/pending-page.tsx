import { useT } from '../../shared/i18n';
import { shellMessages } from '../messages';

/** The router's default pending state: shown at once while a route loads (FE-47). */
export function PendingPage() {
  const t = useT();
  return (
    <p role="status" className="text-muted-fg p-6 text-sm">
      {t(shellMessages.loading)}
    </p>
  );
}
