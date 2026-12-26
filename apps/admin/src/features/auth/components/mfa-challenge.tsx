import { ApiRequestError, signInApi } from '@commerce/api-client';
import { startAuthentication } from '@simplewebauthn/browser';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Input, useFailureToast } from '../../../shared/ui';
import { rememberSession, type SignInResult } from '../lib/finish-sign-in';
import { authMessages } from '../messages';
import type { ApiClientOptions } from '@commerce/api-client';

const m = authMessages.mfa;

type Method = 'totp' | 'webauthn' | 'sms' | 'recovery_code' | 'email_code';
type Challenge = SignInResult & { mfa_token: string };
type Props = {
  api: ApiClientOptions;
  challenge: Challenge;
  onSignedIn: (result: SignInResult & { recovery_codes_remaining?: number | undefined }) => void;
  onRestart: () => void;
};

const FACTOR_LABEL = {
  totp: m.factorTotp,
  webauthn: m.factorWebauthn,
  sms: m.factorSms,
} as const;

const CODE_LENGTH = 6;

/** The second step of sign-in (F01 §12.3): a code, a key or a recovery code against the `mfa_token`. */
export function MfaChallenge({ api, challenge, onSignedIn, onRestart }: Props) {
  const t = useT();
  const factors = challenge.factors ?? [];
  const initial: { method: Method; factorId?: string } =
    challenge.challenge === 'email_code'
      ? { method: 'email_code' }
      : (() => {
          const factor = factors.find((f) => f.id === challenge.default_factor_id) ?? factors[0];
          return factor
            ? { method: factor.type, factorId: factor.id }
            : { method: 'recovery_code' };
        })();
  const [selected, setSelected] = useState(initial);
  const [chooser, setChooser] = useState(false);
  const [code, setCode] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const method = selected.method;

  const verify = useMutation({
    mutationFn: async (value: string | null) => {
      if (method === 'webauthn') {
        const begun = await signInApi.mfaChallenge(api, {
          mfa_token: challenge.mfa_token,
          factor_id: selected.factorId ?? '',
        });
        if (!begun.options || !begun.challenge_id) throw new Error('no options');
        const assertion = await startAuthentication({
          optionsJSON: begun.options as unknown as Parameters<
            typeof startAuthentication
          >[0]['optionsJSON'],
        });
        return signInApi.mfaVerify(api, {
          mfa_token: challenge.mfa_token,
          method: 'webauthn',
          challenge_id: begun.challenge_id,
          assertion: assertion as unknown as Record<string, unknown>,
        });
      }
      return signInApi.mfaVerify(api, {
        mfa_token: challenge.mfa_token,
        method,
        code: value ?? '',
      });
    },
    onSuccess: (result) => {
      rememberSession(result);
      onSignedIn(result);
    },
  });
  const failed = useFailureToast();
  const send = useMutation({
    mutationFn: () =>
      signInApi.mfaChallenge(api, {
        mfa_token: challenge.mfa_token,
        factor_id: selected.factorId ?? '',
      }),
    onSuccess: (sent) => {
      setSentTo(sent.sent_to ?? '');
    },
    onError: failed,
  });

  const choose = (next: { method: Method; factorId?: string }) => {
    setSelected(next);
    setChooser(false);
    setCode('');
    setSentTo(null);
    verify.reset();
    send.reset();
  };

  const error = verify.error;
  const expired =
    error instanceof ApiRequestError &&
    (error.code === 'TOKEN_EXPIRED' || error.code === 'TOKEN_INVALID');
  let failure: { message: MessageDescriptor; params?: Record<string, number> } | null = null;
  if (error) {
    const left = error instanceof ApiRequestError ? error.details?.['attempts_left'] : undefined;
    failure = expired
      ? { message: m.expired }
      : typeof left === 'number'
        ? { message: m.invalidLeft, params: { count: left } }
        : { message: error instanceof ApiRequestError ? m.invalid : authMessages.passkeyFailed };
  }

  const hint: Record<Method, MessageDescriptor> = {
    totp: m.totpHint,
    webauthn: m.webauthnHint,
    sms: m.smsHint,
    recovery_code: m.recoveryHint,
    email_code: m.emailHint,
  };
  const label =
    method === 'recovery_code'
      ? m.recoveryLabel
      : method === 'email_code'
        ? m.emailLabel
        : m.codeLabel;
  const needsSend = method === 'sms' && sentTo === null;

  return (
    <div className="flex flex-col gap-4">
      <p>
        {method === 'sms' && sentTo !== null ? t(m.smsHint, { phone: sentTo }) : t(hint[method])}
      </p>
      {method === 'webauthn' ? (
        <Button
          variant="primary"
          disabled={verify.isPending}
          onClick={() => {
            verify.mutate(null);
          }}
        >
          {t(m.webauthnButton)}
        </Button>
      ) : needsSend ? (
        <Button
          variant="secondary"
          disabled={send.isPending}
          onClick={() => {
            send.mutate();
          }}
        >
          {t(m.smsSend)}
        </Button>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (code !== '') verify.mutate(code);
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(label)}</span>
            <Input
              // The code is the only field of this step.
              // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: the step has one field, focus it
              autoFocus
              autoComplete="one-time-code"
              inputMode={method === 'recovery_code' ? undefined : 'numeric'}
              value={code}
              onChange={(event) => {
                const next = event.target.value;
                setCode(next);
                // Auto-submit on the sixth digit of a TOTP code (§12.3).
                if (method === 'totp' && /^\d+$/.test(next) && next.length === CODE_LENGTH) {
                  verify.mutate(next);
                }
              }}
            />
          </label>
          <Button type="submit" variant="primary" disabled={verify.isPending || code === ''}>
            {t(verify.isPending ? m.verifying : m.verify)}
          </Button>
        </form>
      )}
      {failure ? (
        <div role="alert" className="text-bad-fg text-sm">
          <p>{t(failure.message, failure.params)}</p>
          {expired ? (
            <Button variant="secondary" className="mt-2" onClick={onRestart}>
              {t(m.startAgain)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {chooser ? (
        <ul className="flex flex-col gap-1">
          {factors.map((factor) => (
            <li key={factor.id}>
              <Button
                variant="ghost"
                className="w-full justify-start"
                onClick={() => {
                  choose({ method: factor.type, factorId: factor.id });
                }}
              >
                {t(FACTOR_LABEL[factor.type], { name: factor.name })}
              </Button>
            </li>
          ))}
          {challenge.recovery_code_available ? (
            <li>
              <Button
                variant="ghost"
                className="w-full justify-start"
                onClick={() => {
                  choose({ method: 'recovery_code' });
                }}
              >
                {t(m.useRecovery)}
              </Button>
            </li>
          ) : null}
        </ul>
      ) : factors.length > 1 || challenge.recovery_code_available ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start"
          onClick={() => {
            setChooser(true);
          }}
        >
          {t(m.another)}
        </Button>
      ) : null}
    </div>
  );
}
