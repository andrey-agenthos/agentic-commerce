import { accountApi, invalidateAccount } from '@commerce/api-client';
import { startRegistration } from '@simplewebauthn/browser';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { Button, Dialog, Input } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';

const m = securityMessages;

type Props = {
  kind: 'passkey' | 'security_key';
  onClose: () => void;
  onRecoveryCodes: (codes: string[]) => void;
};

/** Registers a passkey or security key: name it, then the browser asks for the device (§8.7). */
export function AddWebauthnDialog({ kind, onClose, onRecoveryCodes }: Props) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const isPasskey = kind === 'passkey';
  const [name, setName] = useState(
    t(isPasskey ? m.twoStep.defaultNamePasskey : m.twoStep.defaultNameKey),
  );
  const register = useMutation({
    mutationFn: async () => {
      const begun = await accountApi.webauthnRegisterStart(api, { kind });
      const credential = await startRegistration({
        optionsJSON: begun.options as unknown as Parameters<
          typeof startRegistration
        >[0]['optionsJSON'],
      });
      return accountApi.webauthnRegisterFinish(api, {
        challenge_id: begun.challenge_id,
        credential: credential as unknown as Record<string, unknown>,
        name: name.trim(),
      });
    },
    onSuccess: async (result) => {
      await invalidateAccount(queryClient);
      if (result.recovery_codes) onRecoveryCodes(result.recovery_codes);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(isPasskey ? m.twoStep.addTitlePasskey : m.twoStep.addTitleKey)}
      description={t(m.twoStep.addBody)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '') register.mutate();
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
        {register.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.twoStep.webauthnFailed)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t(m.common.cancel)}</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={register.isPending || name.trim() === ''}
          >
            {t(m.common.continue)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
