import { defineMessage } from '../../shared/i18n';

// F01 §12.8 step-up dialog. Namespace `auth`.
export const stepUpMessages = {
  title: defineMessage({ key: 'auth.step_up.title', source: "Confirm it's you" }),
  body: defineMessage({
    key: 'auth.step_up.body',
    source: 'This action needs a recent confirmation of your identity.',
  }),
  password: defineMessage({ key: 'auth.step_up.password', source: 'Password' }),
  totp: defineMessage({ key: 'auth.step_up.totp', source: 'Code from your authenticator app' }),
  recoveryCode: defineMessage({ key: 'auth.step_up.recovery_code', source: 'Recovery code' }),
  emailCode: defineMessage({ key: 'auth.step_up.email_code', source: 'Code from the email' }),
  sendCode: defineMessage({ key: 'auth.step_up.send_code', source: 'Email me a code' }),
  codeSent: defineMessage({ key: 'auth.step_up.code_sent', source: 'We sent a code to {email}.' }),
  passkeyBody: defineMessage({
    key: 'auth.step_up.passkey_body',
    source: 'Use your passkey or security key to confirm.',
  }),
  passkeyButton: defineMessage({ key: 'auth.step_up.passkey_button', source: 'Use passkey' }),
  confirm: defineMessage({ key: 'auth.step_up.confirm', source: 'Confirm' }),
  confirming: defineMessage({ key: 'auth.step_up.confirming', source: 'Confirming…' }),
  failed: defineMessage({
    key: 'auth.step_up.failed',
    source: "That didn't work. Check it and try again.",
  }),
  rateLimited: defineMessage({
    key: 'auth.step_up.rate_limited',
    source: 'Too many attempts. Try again in a few minutes.',
  }),
  another: defineMessage({ key: 'auth.step_up.another', source: 'Use another method' }),
  sso: defineMessage({
    key: 'auth.step_up.sso',
    source: 'Your organization requires single sign-on. Sign in again to continue.',
  }),
  loading: defineMessage({ key: 'auth.step_up.loading', source: 'Loading…' }),
  methods: {
    password: defineMessage({ key: 'auth.step_up.method_password', source: 'Password' }),
    totp: defineMessage({ key: 'auth.step_up.method_totp', source: 'Authenticator app' }),
    webauthn: defineMessage({ key: 'auth.step_up.method_webauthn', source: 'Passkey' }),
    recovery_code: defineMessage({
      key: 'auth.step_up.method_recovery_code',
      source: 'Recovery code',
    }),
    email_code: defineMessage({ key: 'auth.step_up.method_email_code', source: 'Email code' }),
    sso: defineMessage({ key: 'auth.step_up.method_sso', source: 'Single sign-on' }),
  },
} as const;
