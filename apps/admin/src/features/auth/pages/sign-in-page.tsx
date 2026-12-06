import type { ApiClientOptions } from '@commerce/api-client';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { ChangePasswordRequired } from '../components/change-password-required';
import { MfaChallenge } from '../components/mfa-challenge';
import { SignInForm } from '../components/sign-in-form';
import type { SignInResult } from '../lib/finish-sign-in';
import { authMessages } from '../messages';

type Step =
  | { kind: 'credentials' }
  | { kind: 'mfa'; challenge: SignInResult & { mfa_token: string } }
  | { kind: 'change_password' }
  | { kind: 'recovery_notice'; remaining: number };

type SignInPageProps = { api: ApiClientOptions; redirectTo: string | undefined };

/** The sign-in screen: the dashboard's tokens on a quiet page, one centred panel (design README §1). */
export function SignInPage({ api, redirectTo }: SignInPageProps) {
  const t = useT();
  const router = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'credentials' });
  const done = () => {
    // Stale answers belong to the signed-out user; start from a clean cache and router.
    void router.invalidate().then(() => router.navigate({ href: redirectTo ?? '/' }));
  };
  const onResult = (result: SignInResult) => {
    if (result.status === 'mfa_required' && result.mfa_token) {
      setStep({ kind: 'mfa', challenge: { ...result, mfa_token: result.mfa_token } });
    } else if (result.status === 'password_change_required') {
      setStep({ kind: 'change_password' });
    } else {
      done();
    }
  };
  const title =
    step.kind === 'mfa'
      ? authMessages.mfa.title
      : step.kind === 'change_password'
        ? authMessages.changePassword.title
        : authMessages.title;
  return (
    <main className="bg-panel flex min-h-screen items-center justify-center px-4">
      <section
        aria-labelledby="page-title"
        className="bg-bg border-border flex w-full max-w-sm flex-col gap-5 rounded-lg border p-6"
      >
        <div className="flex flex-col gap-1">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <span
              aria-hidden="true"
              className="bg-inverse-bg text-inverse-fg flex size-6 items-center justify-center rounded-md text-xs"
            >
              {t(authMessages.brand).slice(0, 1)}
            </span>
            {t(authMessages.brand)}
          </p>
          <h1 id="page-title" className="mt-3 text-base font-semibold">
            {t(title)}
          </h1>
          {step.kind === 'credentials' ? (
            <p className="text-muted-fg">{t(authMessages.intro)}</p>
          ) : null}
        </div>
        {step.kind === 'credentials' ? <SignInForm api={api} onResult={onResult} /> : null}
        {step.kind === 'mfa' ? (
          <MfaChallenge
            api={api}
            challenge={step.challenge}
            onRestart={() => {
              setStep({ kind: 'credentials' });
            }}
            onSignedIn={(result) => {
              if (result.recovery_codes_remaining !== undefined) {
                setStep({ kind: 'recovery_notice', remaining: result.recovery_codes_remaining });
              } else {
                onResult(result);
              }
            }}
          />
        ) : null}
        {step.kind === 'recovery_notice' ? (
          <div className="flex flex-col gap-4">
            <p role="status">{t(authMessages.mfa.recoveryLeft, { count: step.remaining })}</p>
            <Button variant="primary" onClick={done}>
              {t(authMessages.mfa.continue)}
            </Button>
          </div>
        ) : null}
        {step.kind === 'change_password' ? (
          <ChangePasswordRequired api={api} onChanged={done} />
        ) : null}
      </section>
    </main>
  );
}
