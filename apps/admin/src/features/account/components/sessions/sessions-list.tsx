import { accountApi, invalidateAccount, sessionsQueryOptions } from '@commerce/api-client';
import type { Session } from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Input, StatusBadge } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';

const m = securityMessages.sessions;

export type SessionsFilter = 'active' | 'ended';

function RenameDialog({ session, onClose }: { session: Session; onClose: () => void }) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(session.device_name ?? '');
  const rename = useMutation({
    mutationFn: () =>
      accountApi.renameSession(api, { session_id: session.id, device_name: name.trim() }),
    onSuccess: async () => {
      await invalidateAccount(queryClient);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.renameTitle)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '') rename.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(securityMessages.common.name)}</span>
          <Input
            value={name}
            maxLength={100}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        {rename.isError ? <ErrorLine error={rename.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t(securityMessages.common.cancel)}</Button>
          <Button type="submit" variant="primary" disabled={rename.isPending || name.trim() === ''}>
            {t(securityMessages.common.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Sessions and devices (F01 §12.8): this device first, rename, sign out, sign out everywhere else. */
export function SessionsList({
  filter,
  onFilter,
}: {
  filter: SessionsFilter;
  onFilter: (next: SessionsFilter) => void;
}) {
  const t = useT();
  const format = useFormat();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(sessionsQueryOptions(api));
  const [renaming, setRenaming] = useState<Session | null>(null);
  const [revoking, setRevoking] = useState<Session | null>(null);
  const [revokingAll, setRevokingAll] = useState(false);
  const revoke = useMutation({
    mutationFn: (id: string) => accountApi.revokeSession(api, { session_id: id }),
    onSuccess: () => invalidateAccount(queryClient),
  });
  const revokeAll = useMutation({
    mutationFn: () => accountApi.revokeAllSessions(api, { include_current: false }),
    onSuccess: () => invalidateAccount(queryClient),
  });

  const isActive = (session: Session) =>
    session.ended_at === null && (session.status === 'active' || session.status === 'mfa_pending');
  const all = data.items;
  const active = all.filter(isActive);
  const shown = filter === 'active' ? active : all.filter((session) => !isActive(session));
  const others = active.filter((session) => !session.current);

  const device = (session: Session) =>
    session.device_name ??
    (session.browser && session.os
      ? t(m.deviceLabel, { browser: session.browser, os: session.os })
      : (session.browser ?? session.os ?? t(m.unknownDevice)));

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t(m.filterLabel)} className="flex gap-1">
          {(['active', 'ended'] as const).map((value) => (
            <Button
              key={value}
              variant={filter === value ? 'primary' : 'secondary'}
              aria-pressed={filter === value}
              onClick={() => {
                onFilter(value);
              }}
            >
              {t(value === 'active' ? m.filterActive : m.filterEnded)}
            </Button>
          ))}
        </div>
        {others.length > 0 && filter === 'active' ? (
          <Button
            className="ml-auto"
            onClick={() => {
              setRevokingAll(true);
            }}
          >
            {t(m.signOutOthers)}
          </Button>
        ) : null}
      </div>
      {revoke.isError ? <ErrorLine error={revoke.error} /> : null}
      {revokeAll.isError ? <ErrorLine error={revokeAll.error} /> : null}

      {shown.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(filter === 'active' ? m.onlyThis : m.noneEnded)}</p>
      ) : (
        <table aria-label={t(m.tableLabel)} className="w-full text-left text-sm">
          <thead className="text-muted-fg text-xs">
            <tr>
              <th className="py-2 font-medium">{t(m.device)}</th>
              <th className="py-2 font-medium">{t(m.location)}</th>
              <th className="py-2 font-medium">{t(m.method)}</th>
              <th className="py-2 font-medium">{t(m.lastActive)}</th>
              <th className="py-2 font-medium">{t(m.signedIn)}</th>
              <th className="py-2 font-medium">
                <span className="sr-only">{t(m.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((session) => {
              const place = [session.city, session.country].filter(Boolean).join(', ');
              return (
                <tr key={session.id} className="border-border border-t">
                  <td className="py-2 pr-3">
                    <span className="flex items-center gap-2 font-medium">
                      {device(session)}
                      {session.current ? <StatusBadge tone="ok">{t(m.current)}</StatusBadge> : null}
                    </span>
                  </td>
                  <td className="py-2 pr-3">
                    {place ? `${place} · ` : ''}
                    <span className="num text-muted-fg">{session.ip_masked}</span>
                  </td>
                  <td className="py-2 pr-3">
                    {session.auth_method}
                    {session.aal >= 2 ? (
                      <StatusBadge tone="info" className="ml-2">
                        {t(m.mfa)}
                      </StatusBadge>
                    ) : null}
                  </td>
                  <td className="py-2 pr-3">
                    {session.ended_at
                      ? t(m.ended, { when: format.relative(session.ended_at) })
                      : session.current
                        ? t(m.activeNow)
                        : format.relative(session.last_active_at)}
                  </td>
                  <td className="py-2 pr-3">{format.date(session.created_at)}</td>
                  <td className="py-2 text-right">
                    {isActive(session) ? (
                      <span className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            setRenaming(session);
                          }}
                        >
                          {t(securityMessages.common.rename)}
                        </Button>
                        {session.current ? null : (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setRevoking(session);
                            }}
                          >
                            {t(m.signOut)}
                          </Button>
                        )}
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {renaming ? (
        <RenameDialog
          key={renaming.id}
          session={renaming}
          onClose={() => {
            setRenaming(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t(m.signOutTitle)}
        body={t(m.signOutBody)}
        confirmLabel={t(m.signOut)}
        destructive
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
        }}
      />
      <ConfirmDialog
        open={revokingAll}
        onOpenChange={setRevokingAll}
        title={t(m.signOutOthersTitle)}
        body={t(m.signOutOthersBody)}
        confirmLabel={t(m.signOutOthers)}
        destructive
        onConfirm={() => {
          revokeAll.mutate();
        }}
      />
    </div>
  );
}
