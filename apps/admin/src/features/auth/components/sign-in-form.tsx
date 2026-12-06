import { ApiRequestError, signInApi } from '@commerce/api-client';
import { authSignInPassword } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  WebAuthnAbortService,
} from '@simplewebauthn/browser';
import { useMutation } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from '@tanstack/react-router';
import { Controller, useForm } from 'react-hook-form';
import type { z } from 'zod';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input } from '../../../shared/ui';
import { signInMutation } from '../api/mutations';
import { rememberSession, type SignInResult } from '../lib/finish-sign-in';
import { authMessages } from '../messages';

// FE-60: the contract schema, not a copy of it.
const schema = authSignInPassword.input.pick({ email: true, password: true, remember: true });
type Values = z.input<typeof schema>;

type SignInFormProps = {
  api: Parameters<typeof signInMutation>[0];
  /** The answer of a primary sign-in: a session, a password change to make, or the MFA challenge. */
  onResult: (result: SignInResult) => void;
};

type PasskeyOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];

export function SignInForm({ api, onResult }: SignInFormProps) {
  const t = useT();
  const mutation = useMutation(signInMutation(api));
  const passkey = useMutation({
    mutationFn: async (conditional: boolean) => {
      const { challenge_id, options } = await signInApi.passkeyOptions(api);
      const assertion = await startAuthentication({
        optionsJSON: options as unknown as PasskeyOptions,
        useBrowserAutofill: conditional,
      });
      return signInApi.passkey(api, {
        challenge_id,
        assertion: assertion as unknown as Record<string, unknown>,
        remember: true,
      });
    },
    onSuccess: (result) => {
      rememberSession(result);
      onResult(result);
    },
  });
  const { mutate: startPasskey } = passkey;
  useEffect(() => {
    // Conditional UI: the browser offers passkeys in the email field's autofill (§12.2). The
    // ceremony is a browser API, so this effect only synchronizes with it.
    let cancelled = false;
    void browserSupportsWebAuthnAutofill().then((supported) => {
      if (supported && !cancelled) startPasskey(true);
    });
    return () => {
      cancelled = true;
      WebAuthnAbortService.cancelCeremony();
    };
  }, [startPasskey]);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '', remember: true },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit((values) => {
    mutation.mutate(values, {
      onSuccess: (result) => {
        rememberSession(result);
        onResult(result);
      },
    });
  });

  const error = mutation.error;
  // A dismissed autofill prompt is not an error; only the button's attempt is reported.
  const failure =
    error instanceof ApiRequestError && error.status === 401
      ? authMessages.invalidCredentials
      : error instanceof ApiRequestError && error.status === 429
        ? authMessages.rateLimited
        : error
          ? authMessages.failed
          : null;

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="email" className="text-sm font-medium">
          {t(authMessages.email)}
        </label>
        <Input
          id="email"
          type="email"
          autoComplete="username webauthn"
          aria-invalid={errors.email ? true : undefined}
          {...form.register('email')}
        />
        {errors.email ? <p className="text-bad-fg text-xs">{t(authMessages.required)}</p> : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="password" className="text-sm font-medium">
          {t(authMessages.password)}
        </label>
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={errors.password ? true : undefined}
          {...form.register('password')}
        />
        {errors.password ? <p className="text-bad-fg text-xs">{t(authMessages.required)}</p> : null}
      </div>
      <div className="flex items-center gap-2 text-sm">
        <Controller
          control={form.control}
          name="remember"
          render={({ field }) => (
            <Checkbox
              id="remember"
              checked={field.value === true}
              onCheckedChange={field.onChange}
            />
          )}
        />
        <label htmlFor="remember">{t(authMessages.remember)}</label>
      </div>
      {failure ? (
        <div role="alert" className="text-bad-fg text-sm">
          <p>{t(failure)}</p>
          {error instanceof ApiRequestError && error.requestId ? (
            <p className="text-muted-fg font-mono">
              {t(authMessages.requestId, { id: error.requestId })}
            </p>
          ) : null}
        </div>
      ) : null}
      <Button type="submit" variant="primary" disabled={mutation.isPending}>
        {t(mutation.isPending ? authMessages.submitting : authMessages.submit)}
      </Button>
      <Button
        variant="secondary"
        disabled={passkey.isPending}
        onClick={() => {
          passkey.mutate(false);
        }}
      >
        {t(authMessages.passkey)}
      </Button>
      <Link to="/forgot-password" className="text-accent-fg text-sm underline">
        {t(authMessages.forgot)}
      </Link>
      {passkey.isError && !passkey.variables ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(authMessages.passkeyFailed)}
        </p>
      ) : null}
    </form>
  );
}
