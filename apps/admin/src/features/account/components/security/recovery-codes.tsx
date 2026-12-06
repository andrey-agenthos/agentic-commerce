import { accountApi, invalidateAccount } from '@commerce/api-client';
import type { User } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { Button, Checkbox, ConfirmDialog, Dialog, StatusBadge } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';

const m = securityMessages;

type RecoveryCodesDialogProps = { codes: readonly string[]; onClose: () => void };

/**
 * The codes are shown once (F01 §12.8): copy, download, and the dialog stays until the user
 * confirms they saved them.
 */
export function RecoveryCodesDialog({ codes, onClose }: RecoveryCodesDialogProps) {
  const t = useT();
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');

  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = t(m.recovery.fileName);
    link.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && saved) onClose();
      }}
      title={t(m.recovery.dialogTitle)}
      description={t(m.recovery.dialogBody)}
      footer={
        <Button variant="primary" disabled={!saved} onClick={onClose}>
          {t(m.common.done)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <ul className="num bg-panel grid grid-cols-2 gap-x-6 gap-y-1 rounded-md p-3 font-mono text-sm">
          {codes.map((code) => (
            <li key={code}>{code}</li>
          ))}
        </ul>
        <div className="flex gap-2">
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(text).then(() => {
                setCopied(true);
              });
            }}
          >
            {t(copied ? m.common.copied : m.recovery.copyAll)}
          </Button>
          <Button onClick={download}>{t(m.recovery.download)}</Button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={saved}
            onCheckedChange={(checked) => {
              setSaved(checked);
            }}
          />
          {t(m.recovery.saved)}
        </label>
      </div>
    </Dialog>
  );
}

/** Section 3 of the Security tab: how many codes are left, and regenerate. */
export function RecoveryCodesCard({ user }: { user: User }) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(false);
  const regenerate = useMutation({
    mutationFn: () => accountApi.regenerateRecoveryCodes(api),
    onSuccess: () => invalidateAccount(queryClient),
  });
  if (!user.mfa.enabled) return null;
  const remaining = user.mfa.recovery_codes_remaining;
  return (
    <section
      aria-labelledby="sec-recovery"
      className="border-border flex flex-col gap-3 rounded-lg border p-4"
    >
      <div className="flex items-center gap-2">
        <h2 id="sec-recovery" className="text-sm font-semibold">
          {t(m.recovery.title)}
        </h2>
        <StatusBadge tone={remaining <= 2 ? 'warn' : 'neutral'}>
          {t(m.recovery.remaining, { count: remaining })}
        </StatusBadge>
      </div>
      <p className="text-muted-fg text-sm">
        {t(remaining <= 2 ? m.recovery.low : m.recovery.body)}
      </p>
      <div>
        <Button
          onClick={() => {
            setConfirming(true);
          }}
        >
          {t(m.recovery.regenerate)}
        </Button>
      </div>
      {regenerate.isError ? <ErrorLine error={regenerate.error} /> : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.recovery.regenerateTitle)}
        body={t(m.recovery.regenerateBody)}
        confirmLabel={t(m.recovery.regenerate)}
        onConfirm={() => {
          regenerate.mutate();
        }}
      />
      {regenerate.data ? (
        <RecoveryCodesDialog
          codes={regenerate.data.codes}
          onClose={() => {
            regenerate.reset();
          }}
        />
      ) : null}
    </section>
  );
}
