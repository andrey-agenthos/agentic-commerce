import { accountApi, invalidateAccount } from '@commerce/api-client';
import type { User } from '@commerce/contracts';
import { meChangePassword } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, ConfirmDialog, Dialog } from '../../../../shared/ui';
import { useAccountApi } from '../../hooks/use-account';
import { securityMessages } from '../../security-messages';
import { ErrorLine } from '../error-line';
import { PasswordField } from '../password-field';

const m = securityMessages;

// FE-60: the contract's fields; the 12-character floor (BR-F01-10) and the confirmation are the form's.
const changeSchema = meChangePassword.input
  .extend({
    current_password: z.string().min(1),
    new_password: z.string().min(12),
    confirm: z.string(),
  })
  .refine((values) => values.new_password === values.confirm, { path: ['confirm'] });
const setSchema = z
  .object({ new_password: z.string().min(12), confirm: z.string() })
  .refine((values) => values.new_password === values.confirm, { path: ['confirm'] });
type Values = { current_password?: string; new_password: string; confirm: string };

const SERVER_ERRORS = {
  PASSWORD_BREACHED: m.password.breached,
  PASSWORD_POLICY: m.password.policy,
  INVALID_CREDENTIALS: m.password.wrongCurrent,
} as const;

type Mode = 'change' | 'set';

function PasswordDialog({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const t = useT();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const form = useForm<Values>({
    resolver: zodResolver(mode === 'change' ? changeSchema : setSchema),
    defaultValues: { current_password: '', new_password: '', confirm: '' },
  });
  const mutation = useMutation({
    mutationFn: (values: Values) =>
      mode === 'change'
        ? accountApi.changePassword(api, {
            current_password: values.current_password ?? '',
            new_password: values.new_password,
          })
        : accountApi.setPassword(api, { new_password: values.new_password }),
    onSuccess: async () => {
      await invalidateAccount(queryClient);
      onClose();
    },
  });
  const { errors } = form.formState;
  const fields = [
    ...(mode === 'change'
      ? ([['current_password', m.password.current, 'current-password']] as const)
      : []),
    ['new_password', m.password.next, 'new-password'],
    ['confirm', m.password.confirm, 'new-password'],
  ] as const;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(mode === 'change' ? m.password.change : m.password.set)}
    >
      <form
        noValidate
        className="flex flex-col gap-3"
        onSubmit={(event) =>
          void form.handleSubmit((values) => {
            mutation.mutate(values);
          })(event)
        }
      >
        {fields.map(([name, label, autoComplete]) => (
          <div key={name} className="flex flex-col gap-1">
            <label htmlFor={`pw-${name}`} className="text-sm font-medium">
              {t(label)}
            </label>
            <PasswordField
              id={`pw-${name}`}
              autoComplete={autoComplete}
              aria-invalid={errors[name] ? true : undefined}
              {...form.register(name)}
            />
            {errors[name] ? (
              <p role="alert" className="text-bad-fg text-xs">
                {t(
                  name === 'confirm'
                    ? m.password.mismatch
                    : name === 'new_password'
                      ? m.password.tooShort
                      : m.common.required,
                )}
              </p>
            ) : null}
          </div>
        ))}
        {mutation.isError ? <ErrorLine error={mutation.error} messages={SERVER_ERRORS} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t(m.common.cancel)}</Button>
          <Button type="submit" variant="primary" disabled={mutation.isPending}>
            {t(mutation.isPending ? m.common.saving : m.common.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Section 1 of the Security tab (F01 §12.8): change, set or remove the password. */
export function PasswordCard({ user }: { user: User }) {
  const t = useT();
  const format = useFormat();
  const api = useAccountApi();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Mode | null>(null);
  const [removing, setRemoving] = useState(false);
  const remove = useMutation({
    mutationFn: () => accountApi.removePassword(api),
    onSuccess: () => invalidateAccount(queryClient),
  });
  const hasOtherMethod =
    user.login_methods.some((method) => method !== 'password') ||
    user.mfa.factors.some((factor) => factor.is_passwordless);

  return (
    <section
      aria-labelledby="sec-password"
      className="border-border flex flex-col gap-3 rounded-lg border p-4"
    >
      <h2 id="sec-password" className="text-sm font-semibold">
        {t(m.password.title)}
      </h2>
      <p className="text-muted-fg text-sm">
        {user.has_password && user.password_set_at
          ? t(m.password.changedAt, { when: format.relative(user.password_set_at) })
          : t(m.password.none)}
      </p>
      <div className="flex gap-2">
        <Button
          onClick={() => {
            setDialog(user.has_password ? 'change' : 'set');
          }}
        >
          {t(user.has_password ? m.password.change : m.password.set)}
        </Button>
        {user.has_password && hasOtherMethod ? (
          <Button
            variant="ghost"
            onClick={() => {
              setRemoving(true);
            }}
          >
            {t(m.password.remove)}
          </Button>
        ) : null}
      </div>
      {remove.isError ? (
        <ErrorLine error={remove.error} messages={{ LAST_LOGIN_METHOD: m.password.lastMethod }} />
      ) : null}
      {dialog ? (
        <PasswordDialog
          mode={dialog}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t(m.password.removeTitle)}
        body={t(m.password.removeBody)}
        confirmLabel={t(m.password.remove)}
        destructive
        onConfirm={() => {
          remove.mutate();
        }}
      />
    </section>
  );
}
