import { ApiRequestError, accountApi, stepUpOptionsQueryOptions } from '@commerce/api-client';
import type { ApiClientOptions } from '@commerce/api-client';
import { startAuthentication } from '@simplewebauthn/browser';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, useFailureToast } from '../../../shared/ui';
import { stepUpGate } from '../lib/step-up-gate';
import { stepUpMessages } from '../step-up-messages';

type Method = keyof typeof stepUpMessages.methods;

/** Mounted once at the root: shows the step-up dialog whenever the gate is asked to confirm the user. */
export function StepUpHost({ api }: { api: ApiClientOptions }) {
  const [open, setOpen] = useState(false);
  const settle = useRef<((confirmed: boolean) => void) | null>(null);

  useEffect(
    // Registers with the app-wide gate wrapped around `fetch` (an external system, 05 §2).
    () =>
      stepUpGate.register(
        () =>
          new Promise<boolean>((resolve) => {
            settle.current = resolve;
            setOpen(true);
          }),
      ),
    [],
  );

  const finish = (confirmed: boolean) => {
    setOpen(false);
    settle.current?.(confirmed);
    settle.current = null;
  };
  return open ? <StepUpDialog api={api} onDone={finish} /> : null;
}

function StepUpDialog({
  api,
  onDone,
}: {
  api: ApiClientOptions;
  onDone: (confirmed: boolean) => void;
}) {
  const t = useT();
  const options = useQuery(stepUpOptionsQueryOptions(api));
  const [chosen, setChosen] = useState<Method | null>(null);
  const available: Method[] = options.data?.methods ?? [];
  const method = chosen && available.includes(chosen) ? chosen : (available[0] ?? null);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onDone(false);
      }}
      title={t(stepUpMessages.title)}
      description={t(stepUpMessages.body)}
    >
      {options.isPending ? (
        <p className="text-muted-fg text-sm">{t(stepUpMessages.loading)}</p>
      ) : method === null || !options.data ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(stepUpMessages.failed)}
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <MethodForm
            key={method}
            api={api}
            method={method}
            webauthn={{
              challengeId: options.data.challenge_id,
              options: options.data.webauthn_options,
            }}
            onConfirmed={() => {
              onDone(true);
            }}
          />
          {available.length > 1 ? (
            <div className="flex flex-wrap gap-2">
              {available
                .filter((item) => item !== method)
                .map((item) => (
                  <Button
                    key={item}
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setChosen(item);
                    }}
                  >
                    {t(stepUpMessages.methods[item])}
                  </Button>
                ))}
            </div>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

type MethodFormProps = {
  api: ApiClientOptions;
  method: Method;
  webauthn: { challengeId: string | undefined; options: Record<string, unknown> | undefined };
  onConfirmed: () => void;
};

function MethodForm({ api, method, webauthn, onConfirmed }: MethodFormProps) {
  const t = useT();
  const [value, setValue] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);

  const confirm = useMutation({
    mutationFn: async () => {
      if (method === 'webauthn') {
        if (!webauthn.options || !webauthn.challengeId) throw new Error('no options');
        const assertion = await startAuthentication({
          optionsJSON: webauthn.options as unknown as Parameters<
            typeof startAuthentication
          >[0]['optionsJSON'],
        });
        return accountApi.stepUp(api, {
          method,
          challenge_id: webauthn.challengeId,
          assertion: assertion as unknown as Record<string, unknown>,
        });
      }
      return accountApi.stepUp(
        api,
        method === 'password' ? { method, password: value } : { method, code: value },
      );
    },
    onSuccess: onConfirmed,
  });
  const failed = useFailureToast();
  const send = useMutation({
    mutationFn: () => accountApi.stepUpSendCode(api),
    onSuccess: (sent) => {
      setSentTo(sent.sent_to);
    },
    onError: failed,
  });

  const failure =
    confirm.error instanceof ApiRequestError && confirm.error.status === 429
      ? stepUpMessages.rateLimited
      : confirm.error
        ? stepUpMessages.failed
        : null;
  const label: Record<Exclude<Method, 'webauthn' | 'sso'>, typeof stepUpMessages.password> = {
    password: stepUpMessages.password,
    totp: stepUpMessages.totp,
    recovery_code: stepUpMessages.recoveryCode,
    email_code: stepUpMessages.emailCode,
  };

  if (method === 'sso') return <p className="text-sm">{t(stepUpMessages.sso)}</p>;

  const error = failure ? (
    <p role="alert" className="text-bad-fg text-sm">
      {t(failure)}
    </p>
  ) : null;

  if (method === 'webauthn') {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">{t(stepUpMessages.passkeyBody)}</p>
        {error}
        <div>
          <Button
            variant="primary"
            disabled={confirm.isPending}
            onClick={() => {
              confirm.mutate();
            }}
          >
            {t(stepUpMessages.passkeyButton)}
          </Button>
        </div>
      </div>
    );
  }

  const isPassword = method === 'password';
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (value !== '') confirm.mutate();
      }}
    >
      {method === 'email_code' && sentTo === null ? (
        <div>
          <Button
            variant="secondary"
            disabled={send.isPending}
            onClick={() => {
              send.mutate();
            }}
          >
            {t(stepUpMessages.sendCode)}
          </Button>
        </div>
      ) : null}
      {sentTo !== null ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(stepUpMessages.codeSent, { email: sentTo })}
        </p>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t(label[method])}</span>
        <Input
          type={isPassword ? 'password' : 'text'}
          autoComplete={isPassword ? 'current-password' : 'one-time-code'}
          inputMode={isPassword || method === 'recovery_code' ? undefined : 'numeric'}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
          }}
        />
      </label>
      {error}
      <div>
        <Button type="submit" variant="primary" disabled={confirm.isPending || value === ''}>
          {t(confirm.isPending ? stepUpMessages.confirming : stepUpMessages.confirm)}
        </Button>
      </div>
    </form>
  );
}
