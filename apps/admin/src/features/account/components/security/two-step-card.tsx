import { accountApi, invalidateAccount } from '@commerce/api-client';
import type { MfaFactor, User } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Input, StatusBadge } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';
import { AddWebauthnDialog } from './add-webauthn-dialog';
import { RecoveryCodesDialog } from './recovery-codes';
import { TotpSetupDialog } from './totp-setup-dialog';

const m = securityMessages;

function RenameDialog({ factor, onClose }: { factor: MfaFactor; onClose: () => void }) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState(factor.name);
  const rename = useMutation({
    mutationFn: () => accountApi.renameFactor(api, { factor_id: factor.id, name: name.trim() }),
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
      title={t(m.twoStep.renameTitle, { name: factor.name })}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '') rename.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(m.common.name)}</span>
          <Input
            value={name}
            maxLength={64}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        {rename.isError ? <ErrorLine error={rename.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t(m.common.cancel)}</Button>
          <Button type="submit" variant="primary" disabled={rename.isPending || name.trim() === ''}>
            {t(m.common.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

type RowProps = {
  factor: MfaFactor;
  isDefault: boolean;
  onRename: () => void;
  onRemove: () => void;
  onMakeDefault: () => void;
};

function FactorRow({ factor, isDefault, onRename, onRemove, onMakeDefault }: RowProps) {
  const t = useT();
  const format = useFormat();
  const type =
    factor.type === 'webauthn'
      ? factor.is_passwordless
        ? m.twoStep.typePasskey
        : m.twoStep.typeKey
      : factor.type === 'totp'
        ? m.twoStep.authenticator
        : m.twoStep.sms;
  return (
    <li className="border-border flex flex-wrap items-center gap-3 border-t py-2 first:border-t-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="flex items-center gap-2 text-sm font-medium">
          {factor.name}
          {isDefault ? <StatusBadge tone="info">{t(m.twoStep.defaultFactor)}</StatusBadge> : null}
        </span>
        <span className="text-muted-fg text-xs">
          {t(m.twoStep.meta, {
            type: factor.backed_up ? t(m.twoStep.syncedType, { type: t(type) }) : t(type),
            added: t(m.twoStep.added, { when: format.date(factor.created_at) }),
            used: factor.last_used_at
              ? t(m.twoStep.lastUsed, { when: format.relative(factor.last_used_at) })
              : t(m.twoStep.unused),
          })}
        </span>
      </div>
      <div className="flex gap-1">
        {isDefault ? null : (
          <Button variant="ghost" size="sm" onClick={onMakeDefault}>
            {t(m.twoStep.makeDefault)}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onRename}>
          {t(m.common.rename)}
        </Button>
        <Button variant="ghost" size="sm" onClick={onRemove}>
          {t(m.common.remove)}
        </Button>
      </div>
    </li>
  );
}

type Add = { kind: 'passkey' | 'security_key' } | null;

/** Section 2 of the Security tab (F01 §12.8): factors, setup, default method. */
export function TwoStepCard({ user }: { user: User }) {
  const t = useT();
  const format = useFormat();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState<Add>(null);
  const [renaming, setRenaming] = useState<MfaFactor | null>(null);
  const [removing, setRemoving] = useState<MfaFactor | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  const start = useMutation({ mutationFn: () => accountApi.totpEnrollStart(api) });
  const makeDefault = useMutation({
    mutationFn: (factorId: string) => accountApi.setDefaultFactor(api, { factor_id: factorId }),
    onSuccess: () => invalidateAccount(queryClient),
  });
  const remove = useMutation({
    mutationFn: (factorId: string) => accountApi.removeFactor(api, { factor_id: factorId }),
    onSuccess: () => invalidateAccount(queryClient),
  });

  const keys = user.mfa.factors.filter((factor) => factor.type === 'webauthn');
  const totp = user.mfa.factors.filter((factor) => factor.type === 'totp');
  const sms = user.mfa.factors.filter((factor) => factor.type === 'sms');
  const requirements = user.org_requirements.filter(
    (requirement) => requirement.mfa_required && !user.mfa.enabled,
  );
  const row = (factor: MfaFactor) => (
    <FactorRow
      key={factor.id}
      factor={factor}
      isDefault={factor.id === user.mfa.default_factor_id}
      onRename={() => {
        setRenaming(factor);
      }}
      onRemove={() => {
        setRemoving(factor);
      }}
      onMakeDefault={() => {
        makeDefault.mutate(factor.id);
      }}
    />
  );

  return (
    <section
      aria-labelledby="sec-two-step"
      className="border-border flex flex-col gap-4 rounded-lg border p-4"
    >
      <div className="flex items-center gap-2">
        <h2 id="sec-two-step" className="text-sm font-semibold">
          {t(m.twoStep.title)}
        </h2>
        <StatusBadge tone={user.mfa.enabled ? 'ok' : 'neutral'}>
          {t(user.mfa.enabled ? m.twoStep.on : m.twoStep.off)}
        </StatusBadge>
      </div>
      <p className="text-muted-fg text-sm">{t(m.twoStep.body)}</p>
      {requirements.map((requirement) => (
        <p
          key={requirement.organization_id}
          role="alert"
          className="bg-bad-bg text-bad-fg rounded-md px-3 py-2 text-sm"
        >
          {requirement.mfa_deadline
            ? t(m.twoStep.requiredBy, {
                organization: requirement.organization_name,
                date: format.date(requirement.mfa_deadline),
              })
            : t(m.twoStep.required, { organization: requirement.organization_name })}
        </p>
      ))}

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-medium">{t(m.twoStep.passkeys)}</h3>
        {keys.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.twoStep.noPasskeys)}</p>
        ) : (
          <ul>{keys.map(row)}</ul>
        )}
        <div className="flex gap-2">
          <Button
            onClick={() => {
              setAdding({ kind: 'passkey' });
            }}
          >
            {t(m.twoStep.addPasskey)}
          </Button>
          <Button
            onClick={() => {
              setAdding({ kind: 'security_key' });
            }}
          >
            {t(m.twoStep.addKey)}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          {t(m.twoStep.authenticator)}
          <StatusBadge tone={totp.length > 0 ? 'ok' : 'neutral'}>
            {t(totp.length > 0 ? m.twoStep.configured : m.twoStep.notConfigured)}
          </StatusBadge>
        </h3>
        {totp.length > 0 ? <ul>{totp.map(row)}</ul> : null}
        <div>
          <Button
            disabled={start.isPending}
            onClick={() => {
              start.mutate();
            }}
          >
            {t(m.twoStep.setUp)}
          </Button>
        </div>
      </div>

      {sms.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">{t(m.twoStep.sms)}</h3>
          <ul>{sms.map(row)}</ul>
        </div>
      ) : null}

      {start.isError ? <ErrorLine error={start.error} /> : null}
      {makeDefault.isError ? <ErrorLine error={makeDefault.error} /> : null}
      {remove.isError ? <ErrorLine error={remove.error} /> : null}

      {adding ? (
        <AddWebauthnDialog
          kind={adding.kind}
          onClose={() => {
            setAdding(null);
          }}
          onRecoveryCodes={setCodes}
        />
      ) : null}
      {start.data ? (
        <TotpSetupDialog
          enrollment={start.data}
          onClose={() => {
            start.reset();
          }}
          onRecoveryCodes={setCodes}
        />
      ) : null}
      {renaming ? (
        <RenameDialog
          factor={renaming}
          onClose={() => {
            setRenaming(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.twoStep.removeTitle, { name: removing?.name ?? '' })}
        body={t(m.twoStep.removeBody)}
        confirmLabel={t(m.common.remove)}
        destructive
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
        }}
      />
      {codes ? (
        <RecoveryCodesDialog
          codes={codes}
          onClose={() => {
            setCodes(null);
          }}
        />
      ) : null}
    </section>
  );
}
