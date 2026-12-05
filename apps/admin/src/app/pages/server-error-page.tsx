import { useT } from '../../shared/i18n';
import { ActionButton, MessagePage } from '../components/message-page';
import { shellMessages } from '../messages';

type ServerErrorPageProps = { requestId: string | null; onRetry: () => void };

/** 500: the request id is what support asks for. */
export function ServerErrorPage({ requestId, onRetry }: ServerErrorPageProps) {
  const t = useT();
  return (
    <MessagePage
      title={t(shellMessages.errors.serverTitle)}
      actions={<ActionButton onClick={onRetry}>{t(shellMessages.errors.retry)}</ActionButton>}
    >
      <p>{t(shellMessages.errors.serverBody)}</p>
      {requestId === null ? null : (
        <p className="font-mono text-sm">{t(shellMessages.errors.requestId, { id: requestId })}</p>
      )}
    </MessagePage>
  );
}
