import { defineMessage } from '@commerce/messages';

// The text of the F01.5/F01.6 account security emails (F01 §12.13). The mailer renders
// `emails_staff.<template>.subject` and `.body` in the recipient's language with the params the code
// passes (`EmailMessage.params`). Links appear only in the placeholders named `…_url`.

export const mfaFactorAddedEmail = {
  subject: defineMessage({
    key: 'emails_staff.mfa_factor_added.subject',
    source: 'A new sign-in method was added to your account',
    description:
      'Subject of the email that tells a user a second sign-in factor was added to their account.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.mfa_factor_added.body',
    source:
      '{factor_name} ({factor_type}) was added as a second step for signing in. If this was not you, secure your account now: {security_url}',
    description:
      'Body of the email after a second factor was added. {factor_name} is the name the user gave it, {factor_type} its kind (authenticator app, security key, passkey, text message), {security_url} opens the security settings.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'factor_name', type: 'string', example: 'Work phone' },
      { name: 'factor_type', type: 'string', example: 'authenticator app' },
      {
        name: 'security_url',
        type: 'string',
        example: 'https://dashboard.example.test/account/security',
      },
    ],
  }),
};

export const mfaFactorRemovedEmail = {
  subject: defineMessage({
    key: 'emails_staff.mfa_factor_removed.subject',
    source: 'A sign-in method was removed from your account',
    description:
      'Subject of the email that tells a user a second sign-in factor was removed from their account.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.mfa_factor_removed.body',
    source:
      '{factor_name} ({factor_type}) was removed from your account and your other sessions were signed out. If this was not you, secure your account now: {security_url}',
    description:
      'Body of the email after a second factor was removed. {factor_name} is its name, {factor_type} its kind, {security_url} opens the security settings.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'factor_name', type: 'string', example: 'Work phone' },
      { name: 'factor_type', type: 'string', example: 'authenticator app' },
      {
        name: 'security_url',
        type: 'string',
        example: 'https://dashboard.example.test/account/security',
      },
    ],
  }),
};

export const recoveryCodeUsedEmail = {
  subject: defineMessage({
    key: 'emails_staff.recovery_code_used.subject',
    source: 'A recovery code was used on your account',
    description: 'Subject of the email that tells a user a recovery code was used to sign in.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.recovery_code_used.body',
    source:
      'A recovery code was used to sign in to your account. You have {remaining} recovery codes left. If this was not you, secure your account now: {security_url}',
    description:
      'Body of the email after a recovery code was used. {remaining} is how many unused codes are left, {security_url} opens the security settings.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'remaining', type: 'string', example: '7' },
      {
        name: 'security_url',
        type: 'string',
        example: 'https://dashboard.example.test/account/security',
      },
    ],
  }),
};

export const newDeviceSignInEmail = {
  subject: defineMessage({
    key: 'emails_staff.new_device_sign_in.subject',
    source: 'New sign-in to your account',
    description:
      'Subject of the email that tells a user someone signed in from a device not seen before.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.new_device_sign_in.body',
    source:
      'Your account was signed in to from a new device: {browser} on {os} near {location} ({ip_masked}) at {signed_in_at}. If this was not you, secure your account now: {not_me_url}',
    description:
      'Body of the email about a sign-in from a new device. {browser} and {os} name the device, {location} is the approximate place, {ip_masked} the network with its last part hidden, {signed_in_at} the time, {not_me_url} locks the account and starts a password reset.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'browser', type: 'string', example: 'Chrome' },
      { name: 'os', type: 'string', example: 'macOS' },
      { name: 'location', type: 'string', example: 'Sarajevo, BA' },
      { name: 'ip_masked', type: 'string', example: '203.0.113.0/24' },
      { name: 'signed_in_at', type: 'string', example: '5 Dec 2026, 10:12' },
      { name: 'not_me_url', type: 'string', example: 'https://dashboard.example.test/not-me' },
    ],
  }),
};

export const suspiciousSignInCodeEmail = {
  subject: defineMessage({
    key: 'emails_staff.suspicious_sign_in_code.subject',
    source: 'Your sign-in code',
    description: 'Subject of the email that carries the code for a sign-in that looked unusual.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.suspicious_sign_in_code.body',
    source:
      'Your sign-in code is {code}. It works for {expires_in_minutes} minutes. If you did not try to sign in, change your password.',
    description:
      'Body of the email with the 6-digit code that confirms a sign-in from an unusual place or device. {code} is the code and {expires_in_minutes} how many minutes it works.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'code', type: 'string', example: '123456' },
      { name: 'expires_in_minutes', type: 'string', example: '10' },
    ],
  }),
};

export const emailOtpStepUpEmail = {
  subject: defineMessage({
    key: 'emails_staff.email_otp_step_up.subject',
    source: 'Your confirmation code',
    description:
      'Subject of the email that carries the code a user needs to confirm a sensitive action.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.email_otp_step_up.body',
    source:
      'Your confirmation code is {code}. It works for {expires_in_minutes} minutes. If you did not ask for it, ignore this email and consider changing your password.',
    description:
      'Body of the email with the 6-digit code that re-confirms a user without a password before a sensitive action. {code} is the code and {expires_in_minutes} how many minutes it works.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'code', type: 'string', example: '123456' },
      { name: 'expires_in_minutes', type: 'string', example: '10' },
    ],
  }),
};

export const sessionsRevokedEverywhereEmail = {
  subject: defineMessage({
    key: 'emails_staff.sessions_revoked_everywhere.subject',
    source: 'You were signed out of your sessions',
    description: 'Subject of the email that tells a user their sessions were ended.',
    ui_element: 'email_subject',
    max_length: 78,
    placeholders: [],
  }),
  body: defineMessage({
    key: 'emails_staff.sessions_revoked_everywhere.body',
    source:
      '{revoked_count} sessions of your account were ended from {user_agent}. If this was not you, reset your password now.',
    description:
      'Body of the email after a user signed out of all sessions. {revoked_count} is how many ended, {user_agent} the browser that asked.',
    ui_element: 'email_body',
    placeholders: [
      { name: 'revoked_count', type: 'string', example: '3' },
      { name: 'user_agent', type: 'string', example: 'Chrome on macOS' },
    ],
  }),
};
