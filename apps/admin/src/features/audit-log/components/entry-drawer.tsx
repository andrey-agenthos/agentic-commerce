import type { ApiClientOptions } from '@commerce/api-client';
import type { AuditEntry } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, ErrorPanel } from '../../../shared/ui';
import { auditEntryQuery } from '../api/queries';
import { viewChange, type ChangeView } from '../lib/filters';
import { auditMessages } from '../messages';

type EntryDrawerProps = {
  api: ApiClientOptions;
  /** The row that was opened; the full entry (with its changes) is fetched. */
  entry: AuditEntry | undefined;
  onClose: () => void;
  /** Filters the list to this resource ("Show all changes to this resource"). */
  onShowResource?: (entry: AuditEntry) => void;
};

function text(value: unknown): string {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function ChangeCell({ view, side }: { view: ChangeView; side: 'before' | 'after' }) {
  const t = useT();
  const messages = auditMessages.drawer;
  switch (view.kind) {
    case 'value':
      return (
        <code className="text-xs break-all">
          {text(side === 'before' ? view.before : view.after)}
        </code>
      );
    case 'redacted':
      return <span className="text-muted-fg text-xs">{t(messages.redacted)}</span>;
    case 'patch':
      return side === 'after' ? (
        <ul className="flex flex-col gap-0.5">
          {view.operations.map((operation, index) => (
            <li key={`${operation.path}-${String(index)}`} className="text-xs">
              <code>{[operation.op, operation.path].join(String.fromCharCode(32))}</code>
              {operation.value === undefined ? null : (
                <code className="ml-1">{text(operation.value)}</code>
              )}
            </li>
          ))}
        </ul>
      ) : null;
    case 'sets':
      return (
        <ul className="flex flex-wrap gap-1">
          {(side === 'after' ? view.added : view.removed).map((item) => (
            <li key={text(item)} className="bg-subtle rounded px-1.5 text-xs">
              {t(side === 'after' ? messages.added : messages.removed, { value: text(item) })}
            </li>
          ))}
        </ul>
      );
    case 'json':
      return side === 'after' ? (
        <code className="text-xs break-all">{text(view.value)}</code>
      ) : null;
  }
}

/** The detail drawer of an audit entry (F02 12.16): summary, actor and channel, changes, raw JSON. */
export function EntryDrawer({ api, entry, onClose, onShowResource }: EntryDrawerProps) {
  const t = useT();
  const format = useFormat();
  const [raw, setRaw] = useState(false);
  const messages = auditMessages.drawer;
  const full = useQuery({
    ...auditEntryQuery(api, entry?.id ?? ''),
    enabled: entry !== undefined,
  });
  const detail = full.data ?? entry;

  return (
    <Dialog
      open={entry !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(messages.title)}
      variant="drawer"
    >
      {detail === undefined ? null : (
        <div className="flex flex-col gap-4 text-sm">
          <div className="flex gap-2">
            <Button
              size="sm"
              variant={raw ? 'secondary' : 'primary'}
              aria-pressed={!raw}
              onClick={() => {
                setRaw(false);
              }}
            >
              {t(messages.summary)}
            </Button>
            <Button
              size="sm"
              variant={raw ? 'primary' : 'secondary'}
              aria-pressed={raw}
              onClick={() => {
                setRaw(true);
              }}
            >
              {t(messages.raw)}
            </Button>
          </div>
          {full.isError ? <ErrorPanel error={full.error} /> : null}
          {raw ? (
            <pre className="bg-subtle overflow-auto rounded p-2 text-xs">
              {JSON.stringify(detail, null, 2)}
            </pre>
          ) : (
            <>
              <section>
                <h3 className="font-medium">
                  <code>{detail.operation}</code>
                </h3>
                <p className="text-muted-fg" title={detail.occurred_at}>
                  {format.dateTime(detail.occurred_at)}
                </p>
                <p>{detail.resource.display ?? detail.resource.id}</p>
                {onShowResource && detail.resource.id ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      onShowResource(detail);
                    }}
                  >
                    {t(messages.resourceHistory)}
                  </Button>
                ) : null}
              </section>
              <section>
                <h3 className="font-medium">{t(messages.actor)}</h3>
                <p>{detail.actor.display ?? detail.actor.type}</p>
                <dl className="text-muted-fg grid grid-cols-[auto_1fr] gap-x-3 text-xs">
                  {detail.via.session_id ? (
                    <>
                      <dt>{t(messages.session)}</dt>
                      <dd className="num">{detail.via.session_id}</dd>
                    </>
                  ) : null}
                  {detail.via.api_key_id ? (
                    <>
                      <dt>{t(messages.apiKey)}</dt>
                      <dd className="num">{detail.via.api_key_id}</dd>
                    </>
                  ) : null}
                  {detail.via.app_id ? (
                    <>
                      <dt>{t(messages.app)}</dt>
                      <dd className="num">{detail.via.app_id}</dd>
                    </>
                  ) : null}
                  {detail.via.mcp_session_id ? (
                    <>
                      <dt>{t(messages.mcp)}</dt>
                      <dd className="num">{detail.via.mcp_session_id}</dd>
                    </>
                  ) : null}
                  {detail.request_id ? (
                    <>
                      <dt>{t(messages.requestId)}</dt>
                      <dd className="num flex items-center gap-2">
                        {detail.request_id}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            void navigator.clipboard.writeText(detail.request_id ?? '');
                          }}
                        >
                          {t(messages.copyRequestId)}
                        </Button>
                      </dd>
                    </>
                  ) : null}
                </dl>
              </section>
              <section>
                <h3 className="font-medium">{t(messages.changes)}</h3>
                {detail.changes === null || Object.keys(detail.changes).length === 0 ? (
                  <p className="text-muted-fg">{t(messages.noChanges)}</p>
                ) : (
                  <table className="w-full text-left">
                    <thead className="text-muted-fg text-xs">
                      <tr>
                        <th scope="col">{t(messages.field)}</th>
                        <th scope="col">{t(messages.before)}</th>
                        <th scope="col">{t(messages.after)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {Object.entries(detail.changes).map(([field, value]) => {
                        const view = viewChange(value);
                        return (
                          <tr key={field} className="border-border border-t align-top">
                            <th scope="row" className="pr-2 font-normal">
                              <code className="text-xs">{field}</code>
                            </th>
                            <td className="pr-2">
                              <ChangeCell view={view} side="before" />
                            </td>
                            <td>
                              <ChangeCell view={view} side="after" />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </section>
              {Object.keys(detail.context).length === 0 ? null : (
                <section>
                  <h3 className="font-medium">{t(messages.context)}</h3>
                  <pre className="bg-subtle overflow-auto rounded p-2 text-xs">
                    {JSON.stringify(detail.context, null, 2)}
                  </pre>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
