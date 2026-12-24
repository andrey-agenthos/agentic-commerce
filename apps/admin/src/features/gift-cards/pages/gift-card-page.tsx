import { callOperation } from '@commerce/api-client';
import {
  giftCardActivate,
  giftCardAddNote,
  giftCardAdjustBalance,
  giftCardDeactivate,
  giftCardDelete,
  giftCardResend,
  giftCardResetPin,
  giftCardRevealCode,
  type GiftCard,
  type GiftCardEvent,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useCallback, useState, type ReactNode } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  PageHeader,
  StatusBadge,
  Textarea,
  type StatusTone,
} from '../../../shared/ui';
import { Section } from '../components/section';
import { giftCardEventsQuery, giftCardQuery } from '../api/queries';
import {
  AdjustBalanceDialog,
  ReasonDialog,
  ResendDialog,
  RevealedCode,
  problemOf,
} from '../components/gift-card-dialogs';
import { giftCardMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/gift-cards/$giftCardId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const TONES: Record<GiftCard['status'], StatusTone> = {
  pending: 'info',
  active: 'ok',
  deactivated: 'warn',
  expired: 'neutral',
};
const DASH = '—';

type Dialogs = 'adjust' | 'deactivate' | 'reveal' | 'resend' | 'delete' | null;

/** A gift card: balance, actions, details, recipient, ledger and notes (F13 §12.9). */
export function GiftCardPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { giftCardId, ...params } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: card } = useSuspenseQuery(giftCardQuery(api, environmentId, giftCardId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const permissions = dashboard.permissions;
  const canWrite = can(permissions, 'gift_cards:write');
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [now] = useState(() => Date.now());
  // RevealedCode restarts its timer when onExpire changes: a stable identity keeps the 60 s window.
  const hideCode = useCallback(() => {
    setCode(null);
  }, []);

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    setNotice(null);
    try {
      await action();
      setDialog(null);
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error, t(m.detail.actionFailed)));
    }
  };

  const channelName = (id: string) =>
    dashboard.channels.find((channel) => channel.id === id)?.name ?? id;
  const usable = card.status === 'pending' || card.status === 'deactivated';
  const actions: { key: string; label: string; show: boolean; onClick: () => void }[] = [
    {
      key: 'reveal',
      label: t(m.detail.reveal),
      show: can(permissions, 'gift_cards:reveal_code') && code === null,
      onClick: () => {
        setDialog('reveal');
      },
    },
    {
      key: 'resend',
      label: t(m.resend.open),
      show: canWrite && card.status === 'active',
      onClick: () => {
        setDialog('resend');
      },
    },
    {
      key: 'adjust',
      label: t(m.detail.adjust),
      show: can(permissions, 'gift_cards:adjust_balance'),
      onClick: () => {
        setDialog('adjust');
      },
    },
    {
      key: 'activate',
      label: t(m.detail.activate),
      show: canWrite && usable,
      onClick: () => {
        void run(() => callOperation(client, giftCardActivate, { id: card.id }));
      },
    },
    {
      key: 'deactivate',
      label: t(m.detail.deactivate),
      show: canWrite && card.status === 'active',
      onClick: () => {
        setDialog('deactivate');
      },
    },
    {
      key: 'pin',
      label: t(m.detail.resetPin),
      show: canWrite && card.has_pin,
      onClick: () => {
        void run(async () => {
          const reset = await callOperation(client, giftCardResetPin, { id: card.id });
          setNotice(t(m.detail.newPin, { pin: reset.pin }));
        });
      },
    },
    {
      key: 'delete',
      label: t(m.detail.delete),
      show: can(permissions, 'gift_cards:delete'),
      onClick: () => {
        setDialog('delete');
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={card.masked_code}
        actions={actions
          .filter((action) => action.show)
          .map((action) => (
            <Button key={action.key} variant="secondary" onClick={action.onClick}>
              {action.label}
            </Button>
          ))}
      >
        <StatusBadge tone={TONES[card.status]}>{t(m.statuses[card.status])}</StatusBadge>
      </PageHeader>
      <div className="flex flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {notice ? (
          <p role="status" className="num text-sm">
            {notice}
          </p>
        ) : null}
        <div className="flex flex-wrap items-end gap-6">
          <div className="flex flex-col">
            <span className="text-muted-fg text-xs">{t(m.detail.balance)}</span>
            <span className="num text-2xl font-semibold">
              {format.money(card.current_balance, card.currency)}
            </span>
          </div>
          {code === null ? null : (
            <div className="flex flex-col">
              <span className="text-muted-fg text-xs">{t(m.detail.revealed)}</span>
              <RevealedCode code={code} onExpire={hideCode} />
            </div>
          )}
          {card.locked_until !== null && new Date(card.locked_until).getTime() > now ? (
            <p className="text-warn-fg text-sm">
              {t(m.detail.locked, { until: format.dateTime(card.locked_until) })}
            </p>
          ) : null}
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title={t(m.sections.details)}>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <Row label={t(m.fields.currency)}>{card.currency}</Row>
              <Row label={t(m.fields.initial)}>
                {format.money(card.initial_balance, card.currency)}
              </Row>
              <Row label={t(m.fields.expires)}>
                {card.expires_at === null ? t(m.fields.noExpiry) : format.date(card.expires_at)}
              </Row>
              <Row label={t(m.fields.source)}>
                {t(m.sources[card.source])}
                {card.is_promotional ? ` · ${t(m.promotional)}` : ''}
              </Row>
              <Row label={t(m.fields.channels)}>
                {card.usable_channel_ids.length === 0
                  ? t(m.fields.allChannels)
                  : format.list(card.usable_channel_ids.map(channelName))}
              </Row>
              <Row label={t(m.fields.pin)}>
                {card.has_pin ? t(m.fields.pinYes) : t(m.fields.pinNo)}
              </Row>
              <Row label={t(m.fields.email)}>{card.issued_to_email ?? DASH}</Row>
              <Row label={t(m.fields.tags)}>
                {card.tags.length === 0 ? DASH : format.list(card.tags)}
              </Row>
            </dl>
          </Section>
          <Section title={t(m.sections.recipient)}>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <Row label={t(m.fields.recipientName)}>{card.recipient_name ?? DASH}</Row>
              <Row label={t(m.fields.recipientEmail)}>{card.recipient_email ?? DASH}</Row>
              <Row label={t(m.fields.sender)}>{card.sender_name ?? DASH}</Row>
              <Row label={t(m.fields.message)}>{card.personal_message ?? DASH}</Row>
              <Row label={t(m.fields.sendAt)}>
                {card.send_at === null ? DASH : format.dateTime(card.send_at)}
              </Row>
              <Row label={t(m.fields.delivery)}>{t(m.delivery[card.delivery_status])}</Row>
            </dl>
          </Section>
        </div>
        <Ledger card={card} client={client} />
        {canWrite ? (
          <Section title={t(m.sections.notes)}>
            <Textarea
              aria-label={t(m.fields.note)}
              maxLength={2000}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
            <div>
              <Button
                disabled={note.trim() === ''}
                onClick={() => {
                  void run(async () => {
                    await callOperation(client, giftCardAddNote, {
                      id: card.id,
                      note: note.trim(),
                    });
                    setNote('');
                  });
                }}
              >
                {t(m.notes.add)}
              </Button>
            </div>
          </Section>
        ) : null}
      </div>
      <AdjustBalanceDialog
        key={`adjust-${String(card.version)}`}
        card={card}
        open={dialog === 'adjust'}
        onClose={() => {
          setDialog(null);
        }}
        onSave={(input) =>
          run(() =>
            callOperation(client, giftCardAdjustBalance, {
              id: card.id,
              expected_version: card.version,
              ...input,
            }),
          )
        }
      />
      <ResendDialog
        key={`resend-${String(card.version)}`}
        card={card}
        open={dialog === 'resend'}
        onClose={() => {
          setDialog(null);
        }}
        onSend={(email) =>
          run(async () => {
            const sent = await callOperation(client, giftCardResend, {
              id: card.id,
              ...(email === null ? {} : { email }),
            });
            const to = sent.gift_card.recipient_email ?? sent.gift_card.issued_to_email ?? '';
            const notice = {
              queued: m.resend.queued,
              not_configured: m.resend.waiting,
              retry: m.resend.retrying,
              failed: m.resend.failed,
            }[sent.outcome];
            setNotice(t(notice, { email: to }));
          })
        }
      />
      <ReasonDialog
        open={dialog === 'deactivate'}
        title={t(m.detail.deactivateTitle)}
        confirmLabel={t(m.detail.deactivate)}
        destructive
        onClose={() => {
          setDialog(null);
        }}
        onConfirm={(reason) =>
          run(() => callOperation(client, giftCardDeactivate, { id: card.id, reason }))
        }
      />
      <ReasonDialog
        open={dialog === 'reveal'}
        title={t(m.detail.revealTitle)}
        body={t(m.detail.revealBody)}
        confirmLabel={t(m.detail.reveal)}
        onClose={() => {
          setDialog(null);
        }}
        onConfirm={(reason) =>
          run(async () => {
            const revealed = await callOperation(client, giftCardRevealCode, {
              id: card.id,
              reason,
            });
            setCode(revealed.code);
          })
        }
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t(m.detail.deleteTitle)}
        body={t(m.detail.deleteBody)}
        confirmLabel={t(m.detail.delete)}
        destructive
        onConfirm={() => {
          void run(async () => {
            await callOperation(client, giftCardDelete, { id: card.id });
            await router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/gift-cards',
              params,
              search: {},
            });
          });
        }}
      />
    </>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-fg">{label}</dt>
      <dd className="num">{children}</dd>
    </>
  );
}

/** Every ledger entry: date, event, signed change, balance after, reason or note. */
function Ledger({
  card,
  client,
}: {
  card: GiftCard;
  client: Parameters<typeof giftCardEventsQuery>[0];
}) {
  const t = useT();
  const format = useFormat();
  const query = useInfiniteQuery(giftCardEventsQuery(client, card.id));
  const entries: GiftCardEvent[] = query.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Section title={t(m.sections.ledger)}>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left text-xs">
            <th className="py-1 font-medium">{t(m.ledger.date)}</th>
            <th className="py-1 font-medium">{t(m.ledger.type)}</th>
            <th className="py-1 text-right font-medium">{t(m.ledger.delta)}</th>
            <th className="py-1 text-right font-medium">{t(m.ledger.after)}</th>
            <th className="py-1 pl-4 font-medium">{t(m.ledger.detail)}</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const delta = entry.balance_delta === null ? null : Number(entry.balance_delta);
            return (
              <tr key={entry.id} className="border-border border-t">
                <td className="num py-1.5">{format.dateTime(entry.occurred_at)}</td>
                <td className="py-1.5">{t(m.events[entry.type])}</td>
                <td
                  className={`num py-1.5 text-right ${
                    delta === null ? '' : delta < 0 ? 'text-bad-fg' : 'text-ok-fg'
                  }`}
                >
                  {delta === null
                    ? DASH
                    : `${delta > 0 ? '+' : ''}${format.money(delta, entry.currency)}`}
                </td>
                <td className="num py-1.5 text-right">
                  {entry.balance_after === null
                    ? DASH
                    : format.money(entry.balance_after, entry.currency)}
                </td>
                <td className="py-1.5 pl-4">{entry.note ?? entry.reason ?? DASH}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {query.hasNextPage ? (
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(m.ledger.more)}
          </Button>
        </div>
      ) : null}
    </Section>
  );
}
