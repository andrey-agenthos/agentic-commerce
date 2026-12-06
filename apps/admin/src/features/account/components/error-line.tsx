import { ApiRequestError } from '@commerce/api-client';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { securityMessages } from '../security-messages';

type ErrorLineProps = {
  error: unknown;
  /** API error codes with a message of their own. */
  messages?: Readonly<Record<string, MessageDescriptor>>;
};

/** One inline error under a form or a row; a cancelled step-up reads as what it is. */
export function ErrorLine({ error, messages = {} }: ErrorLineProps) {
  const t = useT();
  const code = error instanceof ApiRequestError ? error.code : null;
  const message =
    (code !== null ? messages[code] : undefined) ??
    (code === 'STEP_UP_REQUIRED'
      ? securityMessages.common.stepUpCancelled
      : securityMessages.common.failed);
  return (
    <p role="alert" className="text-bad-fg text-sm">
      {t(message)}
    </p>
  );
}
