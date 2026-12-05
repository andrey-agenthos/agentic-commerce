import { useState } from 'react';
import { useT } from '../../shared/i18n';
import { ActionButton, MessagePage } from '../components/message-page';
import { shellMessages } from '../messages';

type ForbiddenPageProps = { permission: string | null; section: string };

/** 403 (BR-F25-14): no data is fetched; the user gets text to send to an administrator. */
export function ForbiddenPage({ permission, section }: ForbiddenPageProps) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const code = permission ?? '';

  function copyRequest() {
    const text = t(shellMessages.errors.requestText, {
      section,
      permission: code,
      url: window.location.href,
    });
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
    });
  }

  return (
    <MessagePage
      title={t(shellMessages.errors.forbiddenTitle, { section })}
      actions={
        permission === null ? null : (
          <ActionButton onClick={copyRequest}>{t(shellMessages.errors.copyRequest)}</ActionButton>
        )
      }
    >
      {permission === null ? null : <p>{t(shellMessages.errors.forbiddenBody, { permission })}</p>}
      {copied ? <p role="status">{t(shellMessages.errors.copied)}</p> : null}
    </MessagePage>
  );
}
