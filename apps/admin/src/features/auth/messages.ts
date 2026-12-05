import { defineMessage } from '../../shared/i18n';

export const authMessages = {
  brand: defineMessage({ key: 'auth.sign_in.brand', source: 'Commerce' }),
  intro: defineMessage({
    key: 'auth.sign_in.intro',
    source: 'Sign in to open your dashboard.',
  }),
  title: defineMessage({ key: 'auth.sign_in.title', source: 'Sign in' }),
  email: defineMessage({ key: 'auth.sign_in.email', source: 'Email' }),
  password: defineMessage({ key: 'auth.sign_in.password', source: 'Password' }),
  remember: defineMessage({ key: 'auth.sign_in.remember', source: 'Keep me signed in' }),
  submit: defineMessage({ key: 'auth.sign_in.submit', source: 'Sign in' }),
  submitting: defineMessage({ key: 'auth.sign_in.submitting', source: 'Signing in…' }),
  required: defineMessage({ key: 'auth.sign_in.required', source: 'Enter a value.' }),
  invalidCredentials: defineMessage({
    key: 'auth.sign_in.invalid_credentials',
    source: 'The email or password is not correct.',
  }),
  rateLimited: defineMessage({
    key: 'auth.sign_in.rate_limited',
    source: 'Too many attempts. Try again in a few minutes.',
  }),
  failed: defineMessage({
    key: 'auth.sign_in.failed',
    source: 'Sign-in failed. Try again.',
  }),
  requestId: defineMessage({ key: 'auth.sign_in.request_id', source: 'Request ID: {id}' }),
} as const;
