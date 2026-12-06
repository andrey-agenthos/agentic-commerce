import { ApiRequestError } from '@commerce/api-client';
import type { SecurityImpact } from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT, type MessageDescriptor, type MessageParams } from '../../../shared/i18n';
import { OrgError, type OrgContext } from '../../../shared/org-access';
import { Button, Checkbox, Input } from '../../../shared/ui';
import { invalidateOrganization, previewPolicy, savePolicy } from '../api/queries';
import {
  ABSOLUTE_OPTIONS,
  IDLE_OPTIONS,
  formOfOrganization,
  payloadOfForm,
  type PolicyForm,
} from '../lib/policy';
import { securityMessages } from '../messages';

const SELECT_CLASS =
  'border-border-strong bg-bg h-8 rounded-md border px-2 text-sm outline-none focus:border-accent focus:glow-focus disabled:opacity-60';
const TEXTAREA_CLASS =
  'border-border-strong bg-bg w-full rounded-md border px-2.5 py-1.5 font-mono text-sm outline-none focus:border-accent focus:glow-focus aria-[invalid=true]:border-bad-dot';

type FieldError = { message: MessageDescriptor; params?: MessageParams };

/** `INVALID` answers name the field and a reason (F02.9): show each next to its field. */
export function fieldErrorsOf(error: unknown): Record<string, FieldError> {
  const result: Record<string, FieldError> = {};
  if (!(error instanceof ApiRequestError)) return result;
  const errors = securityMessages.errors;
  for (const item of error.body?.errors ?? []) {
    if (item.code !== 'INVALID' || item.field === undefined) continue;
    const reason = item.details?.['reason'];
    const raw = item.details?.['value'];
    const value = typeof raw === 'string' ? raw : '';
    const ip = item.details?.['ip'];
    result[item.field] =
      reason === 'invalid_cidr'
        ? { message: errors.invalidCidr, params: { value } }
        : reason === 'actor_ip_not_listed'
          ? typeof ip === 'string'
            ? { message: errors.actorIp, params: { ip } }
            : { message: errors.actorIpNoValue }
          : reason === 'actor_has_no_passkey'
            ? { message: errors.noPasskey }
            : reason === 'invalid_domain'
              ? { message: errors.invalidDomain, params: { value } }
              : reason === 'actor_domain_not_listed'
                ? { message: errors.actorDomain }
                : { message: errors.invalid };
  }
  return result;
}

function ImpactPanel({ impact }: { impact: SecurityImpact }) {
  const t = useT();
  const empty = impact.members_without_mfa === 0 && impact.members_outside_domains === 0;
  return (
    <div
      role="status"
      className="border-border bg-panel flex flex-col gap-1 rounded-lg border p-3 text-sm"
    >
      <p className="font-medium">{t(securityMessages.impactTitle)}</p>
      {empty ? <p>{t(securityMessages.impactNone)}</p> : null}
      {impact.members_without_mfa > 0 ? (
        <p>{t(securityMessages.impactNoMfa, { count: impact.members_without_mfa })}</p>
      ) : null}
      {impact.members_outside_domains > 0 ? (
        <p>{t(securityMessages.impactOutside, { count: impact.members_outside_domains })}</p>
      ) : null}
      {impact.members.length > 0 ? (
        <ul className="text-muted-fg mt-1 text-xs">
          {impact.members.map((member) => (
            <li key={member.member_id}>
              {t(securityMessages.impactMember, {
                email: member.email,
                reasons: member.reasons
                  .map((reason) =>
                    t(
                      reason === 'no_mfa'
                        ? securityMessages.impactReasonNoMfa
                        : securityMessages.impactReasonDomain,
                    ),
                  )
                  .join(', '),
              })}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function Fieldset({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="border-border border-b pb-1 text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/** The security policy of F02 12.15: MFA, sessions, IP allowlist, domains, support access. */
export function SecurityPolicyForm({ org }: { org: OrgContext }) {
  const t = useT();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<PolicyForm>(() => formOfOrganization(org.organization.security));
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const writable = org.can('org.settings:manage_security');
  const payload = payloadOfForm(form);
  const key = JSON.stringify(payload);
  const methodsMissing = form.mfaRequired && form.methods.length === 0;

  const save = useMutation({
    mutationFn: () => savePolicy(org.api, org.organization.id, payload, org.organization.version),
    onSuccess: () => invalidateOrganization(queryClient),
  });
  const preview = useMutation({
    mutationFn: () => previewPolicy(org.api, org.organization.id, payload),
    onSuccess: (data) => {
      const { members_without_mfa: a, members_outside_domains: b } = data.impact;
      if (a === 0 && b === 0) save.mutate();
      else setConfirmedKey(key);
    },
  });
  const failure = save.error ?? preview.error;
  const fieldErrors = fieldErrorsOf(failure);
  const generalFailure = failure && Object.keys(fieldErrors).length === 0 ? failure : null;
  const impact =
    save.data && !preview.isPending
      ? save.data.impact
      : confirmedKey === key
        ? preview.data?.impact
        : undefined;

  function patch(next: Partial<PolicyForm>) {
    setForm({ ...form, ...next });
    setConfirmedKey(null);
    save.reset();
    preview.reset();
  }

  function onSubmit() {
    if (confirmedKey === key) save.mutate();
    else preview.mutate();
  }

  const optionLabel = (minutes: number): string =>
    minutes % 1440 === 0
      ? t(securityMessages.days, { count: minutes / 1440 })
      : minutes % 60 === 0
        ? t(securityMessages.hours, { count: minutes / 60 })
        : t(securityMessages.minutes, { count: minutes });
  const hoursLabel = (hours: number): string =>
    hours % 24 === 0 && hours >= 24
      ? t(securityMessages.days, { count: hours / 24 })
      : t(securityMessages.hours, { count: hours });
  const idleOptions = [
    ...new Set([...IDLE_OPTIONS, ...(form.idleMinutes ? [form.idleMinutes] : [])]),
  ].sort((a, b) => a - b);
  const absoluteOptions = [
    ...new Set([...ABSOLUTE_OPTIONS, ...(form.absoluteHours ? [form.absoluteHours] : [])]),
  ].sort((a, b) => a - b);
  const methodLabel = {
    totp: securityMessages.methodTotp,
    webauthn: securityMessages.methodWebauthn,
  } as const;

  return (
    <form
      aria-label={t(securityMessages.mfaSection)}
      className="flex max-w-2xl flex-col gap-6 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (writable && !methodsMissing) onSubmit();
      }}
    >
      {writable ? null : <p className="text-muted-fg text-sm">{t(securityMessages.readOnly)}</p>}
      <Fieldset title={t(securityMessages.mfaSection)}>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={form.mfaRequired}
            disabled={!writable}
            onCheckedChange={(checked) => {
              patch({ mfaRequired: checked });
            }}
          />
          {t(securityMessages.mfaRequired)}
        </label>
        <label className="flex max-w-xs flex-col gap-1 text-sm">
          <span>{t(securityMessages.mfaGrace)}</span>
          <Input
            type="number"
            min={0}
            max={30}
            disabled={!writable}
            value={form.graceDays}
            onChange={(event) => {
              patch({ graceDays: Math.min(30, Math.max(0, Number(event.target.value) || 0)) });
            }}
          />
        </label>
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="mb-1">{t(securityMessages.mfaMethods)}</legend>
          {(['totp', 'webauthn'] as const).map((method) => (
            <label key={method} className="flex items-center gap-2">
              <Checkbox
                checked={form.methods.includes(method)}
                disabled={!writable}
                onCheckedChange={(checked) => {
                  patch({
                    methods: checked
                      ? [...form.methods, method]
                      : form.methods.filter((item) => item !== method),
                  });
                }}
              />
              {t(methodLabel[method])}
            </label>
          ))}
          <span className="text-muted-fg text-xs">{t(securityMessages.methodsHint)}</span>
          {methodsMissing ? (
            <span role="alert" className="text-bad-fg text-xs">
              {t(securityMessages.methodsRequired)}
            </span>
          ) : null}
          {fieldErrors['mfa_allowed_methods'] ? (
            <span role="alert" className="text-bad-fg text-xs">
              {t(
                fieldErrors['mfa_allowed_methods'].message,
                fieldErrors['mfa_allowed_methods'].params,
              )}
            </span>
          ) : null}
        </fieldset>
      </Fieldset>

      <Fieldset title={t(securityMessages.sessionsSection)}>
        <label className="flex max-w-xs flex-col gap-1 text-sm">
          <span>{t(securityMessages.idleTimeout)}</span>
          <select
            className={SELECT_CLASS}
            disabled={!writable}
            value={form.idleMinutes ?? ''}
            onChange={(event) => {
              patch({ idleMinutes: event.target.value === '' ? null : Number(event.target.value) });
            }}
          >
            <option value="">{t(securityMessages.platformDefault)}</option>
            {idleOptions.map((minutes) => (
              <option key={minutes} value={minutes}>
                {optionLabel(minutes)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex max-w-xs flex-col gap-1 text-sm">
          <span>{t(securityMessages.absoluteLifetime)}</span>
          <select
            className={SELECT_CLASS}
            disabled={!writable}
            value={form.absoluteHours ?? ''}
            onChange={(event) => {
              patch({
                absoluteHours: event.target.value === '' ? null : Number(event.target.value),
              });
            }}
          >
            <option value="">{t(securityMessages.platformDefault)}</option>
            {absoluteOptions.map((hours) => (
              <option key={hours} value={hours}>
                {hoursLabel(hours)}
              </option>
            ))}
          </select>
        </label>
      </Fieldset>

      <Fieldset title={t(securityMessages.ipSection)}>
        <label className="flex flex-col gap-1 text-sm">
          <textarea
            rows={4}
            aria-label={t(securityMessages.ipSection)}
            className={TEXTAREA_CLASS}
            disabled={!writable}
            aria-invalid={fieldErrors['ip_allowlist'] ? true : undefined}
            value={form.ipAllowlist}
            onChange={(event) => {
              patch({ ipAllowlist: event.target.value });
            }}
          />
          <span className="text-muted-fg text-xs">{t(securityMessages.ipHint)}</span>
        </label>
        {fieldErrors['ip_allowlist'] ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(fieldErrors['ip_allowlist'].message, fieldErrors['ip_allowlist'].params)}
          </p>
        ) : null}
      </Fieldset>

      <Fieldset title={t(securityMessages.domainsSection)}>
        <label className="flex flex-col gap-1 text-sm">
          <textarea
            rows={3}
            aria-label={t(securityMessages.domainsSection)}
            className={TEXTAREA_CLASS}
            disabled={!writable}
            aria-invalid={fieldErrors['allowed_email_domains'] ? true : undefined}
            value={form.domains}
            onChange={(event) => {
              patch({ domains: event.target.value });
            }}
          />
          <span className="text-muted-fg text-xs">{t(securityMessages.domainsHint)}</span>
        </label>
        {fieldErrors['allowed_email_domains'] ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(
              fieldErrors['allowed_email_domains'].message,
              fieldErrors['allowed_email_domains'].params,
            )}
          </p>
        ) : null}
      </Fieldset>

      <Fieldset title={t(securityMessages.supportSection)}>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={form.supportAccess}
            disabled={!writable}
            onCheckedChange={(checked) => {
              patch({ supportAccess: checked });
            }}
          />
          {t(securityMessages.supportAccess)}
        </label>
      </Fieldset>

      {impact ? <ImpactPanel impact={impact} /> : null}
      {save.isSuccess ? (
        <p role="status" className="text-sm">
          {t(securityMessages.saved)}
        </p>
      ) : null}
      {generalFailure ? <OrgError error={generalFailure} /> : null}
      {writable ? (
        <div>
          <Button
            type="submit"
            variant="primary"
            disabled={save.isPending || preview.isPending || methodsMissing}
          >
            {t(confirmedKey === key ? securityMessages.confirmSave : securityMessages.save)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
