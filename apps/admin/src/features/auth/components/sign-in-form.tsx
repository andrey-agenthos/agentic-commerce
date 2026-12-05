import { ApiRequestError } from '@commerce/api-client';
import { authSignInPassword } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { useT } from '../../../shared/i18n';
import { signInMutation } from '../api/mutations';
import { authMessages } from '../messages';

// FE-60: the contract schema, not a copy of it.
const schema = authSignInPassword.input.pick({ email: true, password: true, remember: true });
type Values = z.input<typeof schema>;

type SignInFormProps = { api: Parameters<typeof signInMutation>[0]; onSignedIn: () => void };

const fieldClass = 'border-border-strong bg-panel w-full rounded-md border px-3 py-1.5 text-sm';

export function SignInForm({ api, onSignedIn }: SignInFormProps) {
  const t = useT();
  const mutation = useMutation(signInMutation(api));
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '', remember: true },
  });
  const { errors } = form.formState;

  const submit = form.handleSubmit((values) => {
    mutation.mutate(values, { onSuccess: onSignedIn });
  });

  const error = mutation.error;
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
        <input
          id="email"
          type="email"
          autoComplete="username"
          aria-invalid={errors.email ? true : undefined}
          className={fieldClass}
          {...form.register('email')}
        />
        {errors.email ? <p className="text-sm">{t(authMessages.required)}</p> : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="password" className="text-sm font-medium">
          {t(authMessages.password)}
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          aria-invalid={errors.password ? true : undefined}
          className={fieldClass}
          {...form.register('password')}
        />
        {errors.password ? <p className="text-sm">{t(authMessages.required)}</p> : null}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" {...form.register('remember')} />
        {t(authMessages.remember)}
      </label>
      {failure ? (
        <div role="alert" className="text-sm">
          <p>{t(failure)}</p>
          {error instanceof ApiRequestError && error.requestId ? (
            <p className="text-muted-fg font-mono">
              {t(authMessages.requestId, { id: error.requestId })}
            </p>
          ) : null}
        </div>
      ) : null}
      <button
        type="submit"
        disabled={mutation.isPending}
        className="border-border-strong bg-subtle rounded-md border px-3 py-1.5 text-sm font-medium"
      >
        {t(mutation.isPending ? authMessages.submitting : authMessages.submit)}
      </button>
    </form>
  );
}
