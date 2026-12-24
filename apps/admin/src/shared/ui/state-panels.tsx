import { ApiRequestError } from '@commerce/api-client';
import type { ReactNode } from 'react';
import { useT } from '../i18n';
import { uiMessages } from './messages';

type ErrorPanelProps = {
  error: unknown;
  onRetry?: () => void;
};

/** An inline error: the message, the code and the request id, and Retry (F25 12.11). */
export function ErrorPanel({ error, onRetry }: ErrorPanelProps) {
  const t = useT();
  const api = error instanceof ApiRequestError ? error : null;
  return (
    <div
      role="alert"
      className="border-border bg-panel in-[.surface-canvas]:surface-card flex flex-col gap-2 rounded-lg border p-4"
    >
      <p className="text-bad-fg font-medium">{t(uiMessages.errorTitle)}</p>
      <p className="text-sm">{api?.message ?? t(uiMessages.errorGeneric)}</p>
      <p className="text-muted-fg flex gap-3 text-xs">
        {api?.code ? <span>{t(uiMessages.errorCode, { code: api.code })}</span> : null}
        {api?.requestId ? <span>{t(uiMessages.errorRequestId, { id: api.requestId })}</span> : null}
      </p>
      {onRetry ? (
        <div>
          <button
            type="button"
            className="border-border rounded border px-3 py-1 text-sm"
            onClick={onRetry}
          >
            {t(uiMessages.retry)}
          </button>
        </div>
      ) : null}
    </div>
  );
}

type EmptyPanelProps = {
  title: string;
  body?: string;
  /** Primary and secondary calls to action. */
  actions?: ReactNode;
};

/** The standard empty state: title, body, actions (illustrations arrive with the design pass). */
export function EmptyPanel({ title, body, actions }: EmptyPanelProps) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <h2 className="text-base font-semibold">{title}</h2>
      {body === undefined ? null : <p className="text-muted-fg max-w-md text-sm">{body}</p>}
      {actions === undefined ? null : <div className="mt-2 flex gap-2">{actions}</div>}
    </div>
  );
}
