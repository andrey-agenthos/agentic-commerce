import { ApiRequestError } from '@commerce/api-client';
import { useT } from '../i18n';
import { uiMessages } from './messages';
import { useToast } from './toast';

/** For actions without their own place for an error: tells the user in a toast why it failed. */
export function useFailureToast() {
  const t = useT();
  const toast = useToast();
  return (error: unknown) => {
    toast.show({
      message:
        error instanceof ApiRequestError && error.body !== null
          ? error.message
          : t(uiMessages.actionFailed),
      durationMs: 10_000,
    });
  };
}
