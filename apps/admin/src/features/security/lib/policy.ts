import type { Organization } from '@commerce/contracts';

export type PolicyForm = {
  mfaRequired: boolean;
  graceDays: number;
  methods: ('totp' | 'webauthn')[];
  idleMinutes: number | null;
  absoluteHours: number | null;
  ipAllowlist: string;
  domains: string;
  supportAccess: boolean;
};

export type PolicyPayload = {
  mfa_required: boolean;
  mfa_grace_period_days: number;
  mfa_allowed_methods?: ('totp' | 'webauthn')[];
  session_idle_timeout_minutes: number | null;
  session_absolute_lifetime_hours: number | null;
  ip_allowlist: string[];
  allowed_email_domains: string[];
  support_access_enabled: boolean;
};

export const IDLE_OPTIONS = [15, 30, 60, 240, 480, 720, 1440, 4320, 10080] as const;
export const ABSOLUTE_OPTIONS = [1, 8, 24, 168, 336, 720, 2160] as const;

const METHODS = ['totp', 'webauthn'] as const;

export function formOfOrganization(security: Organization['security']): PolicyForm {
  return {
    mfaRequired: security.mfa_required,
    graceDays: security.mfa_grace_period_days,
    methods: METHODS.filter((method) => security.mfa_allowed_methods.includes(method)),
    idleMinutes: security.session_idle_timeout_minutes,
    absoluteHours: security.session_absolute_lifetime_hours,
    ipAllowlist: security.ip_allowlist.join('\n'),
    domains: security.allowed_email_domains.join('\n'),
    supportAccess: security.support_access_enabled,
  };
}

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');

export function payloadOfForm(form: PolicyForm): PolicyPayload {
  return {
    mfa_required: form.mfaRequired,
    mfa_grace_period_days: form.graceDays,
    ...(form.methods.length > 0 ? { mfa_allowed_methods: form.methods } : {}),
    session_idle_timeout_minutes: form.idleMinutes,
    session_absolute_lifetime_hours: form.absoluteHours,
    ip_allowlist: lines(form.ipAllowlist),
    allowed_email_domains: lines(form.domains).map((domain) => domain.toLowerCase()),
    support_access_enabled: form.supportAccess,
  };
}
