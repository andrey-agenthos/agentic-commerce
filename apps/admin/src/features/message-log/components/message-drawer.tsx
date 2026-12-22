import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { DROP_REASON_TEXTS, messageResend, type MessageDetail } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ErrorPanel, Sheet, StatusBadge } from '../../../shared/ui';
import { messageQuery } from '../api/queries';
import { STATUS_TONE } from '../lib/status';
import { messageLogMessages as m } from '../lib/messages';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  id: string | undefined;
  /** `messages:configure`: resend of a failed or bounced transactional message. */
  canResend: boolean;
  /** *Show technical details*: references, codes and link addresses. */
  technical: boolean;
  onClose: () => void;
};

const RESENDABLE = new Set<MessageDetail['status']>(['failed', 'bounced']);

/** F19 §12.18 detail drawer: events timeline, rendered preview, delivery details, resend. */
export function MessageDrawer({ client, environmentId, id, canResend, technical, onClose }: Props) {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const detail = useQuery({
    ...messageQuery(client, environmentId, id ?? ''),
    enabled: id !== undefined,
  });
  const resend = useMutation({
    mutationFn: (messageId: string) =>
      callOperation({ ...client, environmentId }, messageResend, { id: messageId }),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const message = detail.data;
  const resendProblem =
    resend.error instanceof ApiRequestError ? resend.error.body?.errors[0]?.message : undefined;

  return (
    <Sheet
      open={id !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.drawer.title)}
      size="lg"
      footer={
        message &&
        canResend &&
        message.message_class === 'transactional' &&
        RESENDABLE.has(message.status) ? (
          <Button
            variant="primary"
            disabled={resend.isPending}
            onClick={() => {
              resend.mutate(message.id);
            }}
          >
            {t(m.drawer.resend)}
          </Button>
        ) : undefined
      }
    >
      {detail.isError ? <ErrorPanel error={detail.error} /> : null}
      {message === undefined ? null : (
        <div className="flex flex-col gap-5 text-sm">
          <section className="flex flex-col gap-1">
            <p className="font-medium">{message.subject ?? message.to_address ?? t(m.hidden)}</p>
            <p className="text-muted-fg flex flex-wrap items-center gap-2">
              <StatusBadge tone={STATUS_TONE[message.status]}>
                {t(m.status[message.status])}
              </StatusBadge>
              {message.drop_reason ? (
                <span>{t(DROP_REASON_TEXTS[message.drop_reason])}</span>
              ) : null}
              <span>{t(m.channel[message.channel])}</span>
              <span>{message.to_address ?? ''}</span>
            </p>
            {resend.data ? (
              <p role="status" className="text-ok-fg">
                {t(m.drawer.resent, { status: t(m.status[resend.data.status]) })}
              </p>
            ) : null}
            {resend.isError ? (
              <p role="alert" className="text-bad-fg">
                {resendProblem ?? t(m.drawer.resendFailed)}
              </p>
            ) : null}
          </section>

          <section aria-label={t(m.drawer.timeline)}>
            <h3 className="mb-1 font-medium">{t(m.drawer.timeline)}</h3>
            {message.events.length === 0 ? (
              <p className="text-muted-fg">{t(m.drawer.noEvents)}</p>
            ) : (
              <ol className="border-border flex flex-col gap-1 border-l pl-3">
                {message.events.map((event, index) => (
                  <li key={`${event.event_type}-${event.occurred_at}-${String(index)}`}>
                    <span className="num text-muted-fg mr-2">
                      {format.dateTime(event.occurred_at)}
                    </span>
                    <span>{t(m.event[event.event_type])}</span>
                    {event.is_machine_open ? (
                      <StatusBadge tone="neutral" className="ml-2">
                        {t(m.drawer.machineOpen)}
                      </StatusBadge>
                    ) : null}
                    {event.is_bot_click ? (
                      <StatusBadge tone="neutral" className="ml-2">
                        {t(m.drawer.botClick)}
                      </StatusBadge>
                    ) : null}
                    {technical && event.bounce_type ? (
                      <span className="text-muted-fg ml-2 text-xs">
                        {t(m.drawer.bounceType, {
                          type: event.bounce_type,
                          code: event.bounce_code ?? '',
                        })}
                      </span>
                    ) : null}
                    {technical && event.url ? (
                      <code className="text-muted-fg ml-2 text-xs break-all">{event.url}</code>
                    ) : null}
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section aria-label={t(m.drawer.delivery)}>
            <h3 className="mb-1 font-medium">{t(m.drawer.delivery)}</h3>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-fg">{t(m.columns.source)}</dt>
              <dd>
                {t(m.source[message.source_type])}
                {technical && message.notification_key ? (
                  <code className="ml-2 text-xs">{message.notification_key}</code>
                ) : null}
              </dd>
              {technical && message.template_id ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.template)}</dt>
                  <dd className="num">{message.template_id}</dd>
                </>
              ) : null}
              {message.locale ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.locale)}</dt>
                  <dd className="num">{message.locale}</dd>
                </>
              ) : null}
              {technical && message.provider_message_id ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.provider)}</dt>
                  <dd className="num break-all">{message.provider_message_id}</dd>
                </>
              ) : null}
              {technical ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.attempts)}</dt>
                  <dd className="num">{format.number(message.attempts)}</dd>
                </>
              ) : null}
              {message.sms_segments !== null ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.smsSegments)}</dt>
                  <dd className="num">{format.number(message.sms_segments)}</dd>
                </>
              ) : null}
              {technical && (message.error_code || message.error_message) ? (
                <>
                  <dt className="text-muted-fg">{t(m.drawer.error)}</dt>
                  <dd className="text-bad-fg">
                    {[message.error_code, message.error_message].filter(Boolean).join(': ')}
                  </dd>
                </>
              ) : null}
            </dl>
          </section>

          {technical && message.tracked_links.length > 0 ? (
            <section aria-label={t(m.drawer.links)}>
              <h3 className="mb-1 font-medium">{t(m.drawer.links)}</h3>
              <ul className="flex flex-col gap-0.5">
                {message.tracked_links.map((link) => (
                  <li key={link.i} className="text-xs break-all">
                    <span className="num text-muted-fg mr-2">{link.i}</span>
                    <code>{link.url}</code>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-label={t(m.drawer.preview)}>
            <h3 className="mb-1 font-medium">{t(m.drawer.preview)}</h3>
            {message.body === null ? (
              <p className="text-muted-fg">{t(m.drawer.noBody)}</p>
            ) : message.body.html !== null ? (
              <iframe
                title={t(m.drawer.previewFrame)}
                sandbox=""
                srcDoc={message.body.html}
                className="border-border h-96 w-full rounded border bg-white"
              />
            ) : (
              <pre className="bg-subtle num overflow-auto rounded p-3 text-xs whitespace-pre-wrap">
                {message.body.content
                  ? JSON.stringify(message.body.content, null, 2)
                  : (message.body.text ?? '')}
              </pre>
            )}
          </section>
        </div>
      )}
    </Sheet>
  );
}
