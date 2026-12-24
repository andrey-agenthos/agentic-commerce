import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  senderIdentityDelete,
  senderIdentityUpdate,
  senderIdentityVerify,
  type SenderIdentity,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Sheet, StatusBadge, type StatusTone } from '../../../shared/ui';
import { senderIdentitiesQuery } from '../api/queries';
import { messagingMessages as m } from '../lib/messages';
import { SenderForm } from './sender-form';

const STATUS_TONE: Record<SenderIdentity['verification_status'], StatusTone> = {
  pending: 'warn',
  verified: 'ok',
  failed: 'bad',
  degraded: 'bad',
};
const RECORD_TONE: Record<'pending' | 'verified' | 'failed', StatusTone> = {
  pending: 'warn',
  verified: 'ok',
  failed: 'bad',
};

const fromOf = (identity: SenderIdentity) =>
  identity.from_email ?? identity.sms_sender ?? identity.viber_sender_name ?? identity.id;

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  writable: boolean;
  adding: boolean;
  onAdding: (open: boolean) => void;
  /** The identity whose DNS records are open (`sid_…`), from the URL. */
  selected: string | undefined;
  onSelect: (id: string | undefined) => void;
};

/** F19 §12.14 Sender identities & domains: table, DNS record detail and "Check now". */
export function SendersTab(props: Props) {
  const { client, environmentId, writable } = props;
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const scoped = { ...client, environmentId };
  const { data } = useSuspenseQuery(senderIdentitiesQuery(client, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SenderIdentity | null>(null);
  const current = data.items.find((item) => item.id === props.selected);

  const run = useMutation({
    mutationFn: async ({ action, id }: { action: 'verify' | 'default' | 'remove'; id: string }) => {
      setProblem(null);
      if (action === 'verify') await callOperation(scoped, senderIdentityVerify, { id });
      else if (action === 'default') {
        await callOperation(scoped, senderIdentityUpdate, { id, is_default: true });
      } else {
        await callOperation(scoped, senderIdentityDelete, { id });
        props.onSelect(undefined);
      }
    },
    onSuccess: () => queryClient.invalidateQueries(),
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  return (
    <div className="surface-card m-6 flex flex-col gap-4 overflow-x-auto p-5">
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.senders.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-2 font-normal">{t(m.senders.column.from)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.name)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.channel)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.domain)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.status)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.dmarc)}</th>
              <th className="py-2 font-normal">{t(m.senders.column.default)}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => (
              <tr key={item.id} className="border-border h-11 border-t">
                <td>
                  <Button
                    variant="ghost"
                    className="num"
                    onClick={() => {
                      props.onSelect(item.id);
                    }}
                  >
                    {fromOf(item)}
                  </Button>
                </td>
                <td>{item.from_name}</td>
                <td>{t(m.channel[item.channel])}</td>
                <td className="num">{item.domain}</td>
                <td>
                  <StatusBadge tone={STATUS_TONE[item.verification_status]}>
                    {t(m.senders.status[item.verification_status])}
                  </StatusBadge>
                </td>
                <td>{item.dmarc_policy ? t(m.senders.dmarc[item.dmarc_policy]) : null}</td>
                <td>
                  {item.is_default ? (
                    <StatusBadge tone="info">{t(m.senders.column.default)}</StatusBadge>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {current ? (
        <Sheet
          open
          size="lg"
          onOpenChange={(open) => {
            if (!open) props.onSelect(undefined);
          }}
          title={fromOf(current)}
          footer={
            writable ? (
              <span className="inline-flex gap-2">
                {current.is_default ? null : (
                  <Button
                    disabled={run.isPending}
                    onClick={() => {
                      run.mutate({ action: 'default', id: current.id });
                    }}
                  >
                    {t(m.senders.detail.makeDefault)}
                  </Button>
                )}
                <Button
                  disabled={run.isPending}
                  onClick={() => {
                    setRemoving(current);
                  }}
                >
                  {t(m.senders.detail.remove)}
                </Button>
                {current.channel === 'email' ? (
                  <Button
                    variant="primary"
                    disabled={run.isPending}
                    onClick={() => {
                      run.mutate({ action: 'verify', id: current.id });
                    }}
                  >
                    {t(m.senders.detail.checkNow)}
                  </Button>
                ) : null}
              </span>
            ) : undefined
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            <div className="flex items-center gap-2">
              <StatusBadge tone={STATUS_TONE[current.verification_status]}>
                {t(m.senders.status[current.verification_status])}
              </StatusBadge>
              <span className="text-muted-fg">
                {current.last_checked_at
                  ? t(m.senders.detail.lastChecked, {
                      at: format.dateTime(current.last_checked_at),
                    })
                  : t(m.senders.detail.neverChecked)}
              </span>
            </div>
            {current.dns_records.length === 0 ? (
              <p className="text-muted-fg">{t(m.senders.detail.noRecords)}</p>
            ) : (
              <>
                <h3 className="font-medium">{t(m.senders.detail.records)}</h3>
                <p className="text-muted-fg">{t(m.senders.detail.guidance)}</p>
                <table className="w-full">
                  <thead>
                    <tr className="text-muted-fg text-left">
                      <th className="py-2 font-normal">{t(m.senders.detail.purpose)}</th>
                      <th className="py-2 font-normal">{t(m.senders.detail.type)}</th>
                      <th className="py-2 font-normal">{t(m.senders.detail.host)}</th>
                      <th className="py-2 font-normal">{t(m.senders.detail.value)}</th>
                      <th className="py-2 font-normal">{t(m.senders.detail.status)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.dns_records.map((record) => (
                      <tr
                        key={`${record.purpose}:${record.host}`}
                        className="border-border border-t"
                      >
                        <td className="py-2">{t(m.senders.recordPurpose[record.purpose])}</td>
                        <td className="num">{record.type}</td>
                        <td className="num break-all">{record.host}</td>
                        <td className="num break-all">
                          <span className="inline-flex items-center gap-2">
                            {record.value}
                            <Button
                              variant="ghost"
                              onClick={() => {
                                void navigator.clipboard.writeText(record.value);
                                setCopied(record.host + record.value);
                              }}
                            >
                              {t(
                                copied === record.host + record.value
                                  ? m.senders.detail.copied
                                  : m.senders.detail.copy,
                              )}
                            </Button>
                          </span>
                        </td>
                        <td>
                          <StatusBadge tone={RECORD_TONE[record.status]}>
                            {t(m.senders.recordStatus[record.status])}
                          </StatusBadge>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </Sheet>
      ) : null}
      {props.adding ? (
        <SenderForm
          client={client}
          environmentId={environmentId}
          onClose={() => {
            props.onAdding(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.senders.detail.removeTitle, { from: removing ? fromOf(removing) : '' })}
        body={t(m.senders.detail.removeBody)}
        confirmLabel={t(m.senders.detail.remove)}
        destructive
        onConfirm={() => {
          if (removing) run.mutate({ action: 'remove', id: removing.id });
          setRemoving(null);
        }}
      />
    </div>
  );
}
