import { accountApi, invalidateAccount, ApiRequestError } from '@commerce/api-client';
import type { z } from 'zod';
import type { meMfaTotpEnrollStart } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { Button, Dialog, Input } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';

const m = securityMessages;

type Enrollment = z.output<typeof meMfaTotpEnrollStart.output>;

type Props = {
  enrollment: Enrollment;
  onClose: () => void;
  /** The recovery codes of a user's first factor, shown once by the caller. */
  onRecoveryCodes: (codes: string[]) => void;
};

/** Authenticator app setup (F01 §12.8): QR code and key, then one valid code turns it on. */
export function TotpSetupDialog({ enrollment, onClose, onRecoveryCodes }: Props) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const verify = useMutation({
    mutationFn: () =>
      accountApi.totpEnrollVerify(api, { factor_id: enrollment.factor_id, code: code.trim() }),
    onSuccess: async (result) => {
      await invalidateAccount(queryClient);
      if (result.recovery_codes) onRecoveryCodes(result.recovery_codes);
      onClose();
    },
  });
  const grouped = enrollment.secret_base32.replace(/(.{4})/g, '$1 ').trim();
  // An <img> never runs script, so the server's SVG is shown as an image, not injected as markup.
  const qr = `data:image/svg+xml;utf8,${encodeURIComponent(enrollment.qr_svg)}`;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.twoStep.totpTitle)}
      description={t(m.twoStep.totpStepScan)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (code.trim() !== '') verify.mutate();
        }}
      >
        <img
          src={qr}
          alt={t(m.twoStep.totpQrLabel)}
          className="size-44 self-center rounded-md bg-white p-2"
        />
        <div className="flex items-center gap-2 text-sm">
          <span>
            {t(m.twoStep.totpManual)} <code className="num font-mono">{grouped}</code>
          </span>
          <Button
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(enrollment.secret_base32).then(() => {
                setCopied(true);
              });
            }}
          >
            {t(copied ? m.common.copied : m.common.copy)}
          </Button>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t(m.twoStep.totpCode)}</span>
          <Input
            autoComplete="one-time-code"
            inputMode="numeric"
            value={code}
            onChange={(event) => {
              setCode(event.target.value);
            }}
          />
        </label>
        {verify.isError ? (
          <ErrorLine
            error={verify.error}
            messages={
              verify.error instanceof ApiRequestError && verify.error.status < 500
                ? { [verify.error.code ?? '']: m.twoStep.totpInvalid }
                : {}
            }
          />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t(m.common.cancel)}</Button>
          <Button type="submit" variant="primary" disabled={verify.isPending || code.trim() === ''}>
            {t(m.twoStep.totpVerify)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
