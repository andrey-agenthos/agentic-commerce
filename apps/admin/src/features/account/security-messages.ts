import { defineMessage } from '../../shared/i18n';

// F01 §12.8 Security, Sessions and Profile tabs of the personal account. Namespace `auth`.
export const securityMessages = {
  common: {
    cancel: defineMessage({ key: 'auth.account.cancel', source: 'Cancel' }),
    save: defineMessage({ key: 'auth.account.save', source: 'Save' }),
    saving: defineMessage({ key: 'auth.account.saving', source: 'Saving…' }),
    done: defineMessage({ key: 'auth.account.done', source: 'Done' }),
    copy: defineMessage({ key: 'auth.account.copy', source: 'Copy' }),
    copied: defineMessage({ key: 'auth.account.copied', source: 'Copied' }),
    remove: defineMessage({ key: 'auth.account.remove', source: 'Remove' }),
    rename: defineMessage({ key: 'auth.account.rename', source: 'Rename' }),
    continue: defineMessage({ key: 'auth.account.continue', source: 'Continue' }),
    required: defineMessage({ key: 'auth.account.required', source: 'Enter a value.' }),
    failed: defineMessage({
      key: 'auth.account.failed',
      source: 'Something went wrong. Try again.',
    }),
    stepUpCancelled: defineMessage({
      key: 'auth.account.step_up_cancelled',
      source: 'Confirm your identity to do this.',
    }),
    never: defineMessage({ key: 'auth.account.never', source: 'Never' }),
    name: defineMessage({ key: 'auth.account.name', source: 'Name' }),
    loadMore: defineMessage({ key: 'auth.account.load_more', source: 'Load more' }),
    showPassword: defineMessage({ key: 'auth.account.show_password', source: 'Show' }),
    hidePassword: defineMessage({ key: 'auth.account.hide_password', source: 'Hide' }),
  },
  password: {
    title: defineMessage({ key: 'auth.account.password.title', source: 'Password' }),
    changedAt: defineMessage({
      key: 'auth.account.password.changed_at',
      source: 'Last changed {when}.',
    }),
    none: defineMessage({
      key: 'auth.account.password.none',
      source: 'You sign in without a password.',
    }),
    change: defineMessage({ key: 'auth.account.password.change', source: 'Change password' }),
    set: defineMessage({ key: 'auth.account.password.set', source: 'Set a password' }),
    remove: defineMessage({ key: 'auth.account.password.remove', source: 'Remove password' }),
    removeTitle: defineMessage({
      key: 'auth.account.password.remove_title',
      source: 'Remove your password?',
    }),
    removeBody: defineMessage({
      key: 'auth.account.password.remove_body',
      source: 'You will sign in with your passkey or a linked account instead.',
    }),
    current: defineMessage({ key: 'auth.account.password.current', source: 'Current password' }),
    next: defineMessage({ key: 'auth.account.password.new', source: 'New password' }),
    confirm: defineMessage({
      key: 'auth.account.password.confirm',
      source: 'Confirm new password',
    }),
    tooShort: defineMessage({
      key: 'auth.account.password.too_short',
      source: 'Use at least 12 characters.',
    }),
    mismatch: defineMessage({
      key: 'auth.account.password.mismatch',
      source: "Passwords don't match.",
    }),
    breached: defineMessage({
      key: 'auth.account.password.breached',
      source: 'This password has appeared in a data breach. Choose a different one.',
    }),
    policy: defineMessage({
      key: 'auth.account.password.policy',
      source: 'This password is too easy to guess. Choose a different one.',
    }),
    wrongCurrent: defineMessage({
      key: 'auth.account.password.wrong_current',
      source: 'The current password is not correct.',
    }),
    lastMethod: defineMessage({
      key: 'auth.account.password.last_method',
      source: 'This is your only way to sign in. Add a passkey first.',
    }),
  },
  twoStep: {
    title: defineMessage({ key: 'auth.account.two_step.title', source: 'Two-step verification' }),
    on: defineMessage({ key: 'auth.account.two_step.on', source: 'On' }),
    off: defineMessage({ key: 'auth.account.two_step.off', source: 'Off' }),
    body: defineMessage({
      key: 'auth.account.two_step.body',
      source: 'Ask for a second proof when you sign in, with a passkey or an authenticator app.',
    }),
    required: defineMessage({
      key: 'auth.account.two_step.required',
      source: '{organization} requires two-step verification.',
    }),
    requiredBy: defineMessage({
      key: 'auth.account.two_step.required_by',
      source: '{organization} requires two-step verification by {date}.',
    }),
    passkeys: defineMessage({
      key: 'auth.account.two_step.passkeys',
      source: 'Passkeys and security keys',
    }),
    noPasskeys: defineMessage({
      key: 'auth.account.two_step.no_passkeys',
      source: 'No passkeys or security keys yet.',
    }),
    addPasskey: defineMessage({ key: 'auth.account.two_step.add_passkey', source: 'Add passkey' }),
    addKey: defineMessage({
      key: 'auth.account.two_step.add_key',
      source: 'Add security key',
    }),
    typePasskey: defineMessage({ key: 'auth.account.two_step.type_passkey', source: 'Passkey' }),
    typeKey: defineMessage({
      key: 'auth.account.two_step.type_key',
      source: 'Security key',
    }),
    syncedType: defineMessage({
      key: 'auth.account.two_step.synced_type',
      source: '{type} (synced)',
    }),
    meta: defineMessage({
      key: 'auth.account.two_step.meta',
      source: '{type} · {added} · {used}',
    }),
    authenticator: defineMessage({
      key: 'auth.account.two_step.authenticator',
      source: 'Authenticator app',
    }),
    configured: defineMessage({ key: 'auth.account.two_step.configured', source: 'Configured' }),
    notConfigured: defineMessage({
      key: 'auth.account.two_step.not_configured',
      source: 'Not configured',
    }),
    setUp: defineMessage({ key: 'auth.account.two_step.set_up', source: 'Set up' }),
    sms: defineMessage({ key: 'auth.account.two_step.sms', source: 'Text message' }),
    added: defineMessage({ key: 'auth.account.two_step.added', source: 'Added {when}' }),
    lastUsed: defineMessage({ key: 'auth.account.two_step.last_used', source: 'Last used {when}' }),
    unused: defineMessage({ key: 'auth.account.two_step.unused', source: 'Not used yet' }),
    defaultFactor: defineMessage({ key: 'auth.account.two_step.default', source: 'Default' }),
    makeDefault: defineMessage({
      key: 'auth.account.two_step.make_default',
      source: 'Make default',
    }),
    removeTitle: defineMessage({
      key: 'auth.account.two_step.remove_title',
      source: 'Remove {name}?',
    }),
    removeBody: defineMessage({
      key: 'auth.account.two_step.remove_body',
      source:
        'You will be signed out of your other devices. Removing your last method turns two-step verification off.',
    }),
    renameTitle: defineMessage({
      key: 'auth.account.two_step.rename_title',
      source: 'Rename {name}',
    }),
    addTitlePasskey: defineMessage({
      key: 'auth.account.two_step.add_title_passkey',
      source: 'Add a passkey',
    }),
    addTitleKey: defineMessage({
      key: 'auth.account.two_step.add_title_key',
      source: 'Add a security key',
    }),
    addBody: defineMessage({
      key: 'auth.account.two_step.add_body',
      source: 'Give it a name you will recognise, then follow your browser’s prompt.',
    }),
    defaultNamePasskey: defineMessage({
      key: 'auth.account.two_step.default_name_passkey',
      source: 'Passkey',
    }),
    defaultNameKey: defineMessage({
      key: 'auth.account.two_step.default_name_key',
      source: 'Security key',
    }),
    webauthnFailed: defineMessage({
      key: 'auth.account.two_step.webauthn_failed',
      source: 'It was not added. The prompt was closed or the device is not supported.',
    }),
    totpTitle: defineMessage({
      key: 'auth.account.two_step.totp_title',
      source: 'Set up an authenticator app',
    }),
    totpStepScan: defineMessage({
      key: 'auth.account.two_step.totp_scan',
      source: 'Scan this code with your authenticator app.',
    }),
    totpQrLabel: defineMessage({
      key: 'auth.account.two_step.totp_qr_label',
      source: 'QR code for your authenticator app',
    }),
    totpManual: defineMessage({
      key: 'auth.account.two_step.totp_manual',
      source: "Can't scan? Enter this key instead:",
    }),
    totpCode: defineMessage({
      key: 'auth.account.two_step.totp_code',
      source: 'Enter the 6-digit code',
    }),
    totpVerify: defineMessage({
      key: 'auth.account.two_step.totp_verify',
      source: 'Verify and turn on',
    }),
    totpInvalid: defineMessage({
      key: 'auth.account.two_step.totp_invalid',
      source: "That code didn't work. Check the time on your device and try again.",
    }),
    start: defineMessage({ key: 'auth.account.two_step.start', source: 'Start' }),
  },
  recovery: {
    title: defineMessage({ key: 'auth.account.recovery.title', source: 'Recovery codes' }),
    remaining: defineMessage({
      key: 'auth.account.recovery.remaining',
      source: '{count} of 10 remaining',
    }),
    body: defineMessage({
      key: 'auth.account.recovery.body',
      source: 'Use a recovery code to sign in when you lose your other methods. Each works once.',
    }),
    low: defineMessage({
      key: 'auth.account.recovery.low',
      source: 'You are running low. Generate new codes.',
    }),
    regenerate: defineMessage({ key: 'auth.account.recovery.regenerate', source: 'Regenerate' }),
    regenerateTitle: defineMessage({
      key: 'auth.account.recovery.regenerate_title',
      source: 'Generate new recovery codes?',
    }),
    regenerateBody: defineMessage({
      key: 'auth.account.recovery.regenerate_body',
      source: 'Your current codes stop working.',
    }),
    dialogTitle: defineMessage({
      key: 'auth.account.recovery.dialog_title',
      source: 'Save your recovery codes',
    }),
    dialogBody: defineMessage({
      key: 'auth.account.recovery.dialog_body',
      source: 'We show these codes once. Store them somewhere safe.',
    }),
    download: defineMessage({ key: 'auth.account.recovery.download', source: 'Download' }),
    copyAll: defineMessage({ key: 'auth.account.recovery.copy_all', source: 'Copy' }),
    saved: defineMessage({
      key: 'auth.account.recovery.saved',
      source: "I've saved these codes",
    }),
    fileName: defineMessage({
      key: 'auth.account.recovery.file_name',
      source: 'recovery-codes.txt',
    }),
  },
  activity: {
    title: defineMessage({ key: 'auth.account.activity.title', source: 'Security activity' }),
    empty: defineMessage({
      key: 'auth.account.activity.empty',
      source: 'No security activity yet.',
    }),
    failure: defineMessage({ key: 'auth.account.activity.failure', source: 'Failed' }),
    warning: defineMessage({ key: 'auth.account.activity.warning', source: 'Warning' }),
    critical: defineMessage({ key: 'auth.account.activity.critical', source: 'Critical' }),
    unknown: defineMessage({ key: 'auth.account.activity.unknown', source: 'Security event' }),
    on: defineMessage({ key: 'auth.account.activity.on', source: '{browser}, {place}' }),
    types: {
      signedIn: defineMessage({ key: 'auth.account.activity.signed_in', source: 'Signed in' }),
      signInFailed: defineMessage({
        key: 'auth.account.activity.sign_in_failed',
        source: 'Failed sign-in attempt',
      }),
      locked: defineMessage({ key: 'auth.account.activity.locked', source: 'Account locked' }),
      unlocked: defineMessage({
        key: 'auth.account.activity.unlocked',
        source: 'Account unlocked',
      }),
      newDevice: defineMessage({
        key: 'auth.account.activity.new_device',
        source: 'Sign-in from a new device',
      }),
      suspicious: defineMessage({
        key: 'auth.account.activity.suspicious',
        source: 'Suspicious sign-in',
      }),
      passwordChanged: defineMessage({
        key: 'auth.account.activity.password_changed',
        source: 'Password changed',
      }),
      passwordReset: defineMessage({
        key: 'auth.account.activity.password_reset',
        source: 'Password reset',
      }),
      passwordBreached: defineMessage({
        key: 'auth.account.activity.password_breached',
        source: 'Password found in a data breach',
      }),
      emailChanged: defineMessage({
        key: 'auth.account.activity.email_changed',
        source: 'Email address changed',
      }),
      factorAdded: defineMessage({
        key: 'auth.account.activity.factor_added',
        source: 'Two-step method added',
      }),
      factorRemoved: defineMessage({
        key: 'auth.account.activity.factor_removed',
        source: 'Two-step method removed',
      }),
      recoveryUsed: defineMessage({
        key: 'auth.account.activity.recovery_used',
        source: 'Recovery code used',
      }),
      recoveryRegenerated: defineMessage({
        key: 'auth.account.activity.recovery_regenerated',
        source: 'Recovery codes regenerated',
      }),
      sessionRevoked: defineMessage({
        key: 'auth.account.activity.session_revoked',
        source: 'Device signed out',
      }),
      sessionsRevoked: defineMessage({
        key: 'auth.account.activity.sessions_revoked',
        source: 'All devices signed out',
      }),
      stepUp: defineMessage({
        key: 'auth.account.activity.step_up',
        source: 'Identity confirmed',
      }),
      stepUpFailed: defineMessage({
        key: 'auth.account.activity.step_up_failed',
        source: 'Identity confirmation failed',
      }),
      profile: defineMessage({
        key: 'auth.account.activity.profile',
        source: 'Profile updated',
      }),
      reported: defineMessage({
        key: 'auth.account.activity.reported',
        source: 'Reported as not you',
      }),
    },
  },
  sessions: {
    title: defineMessage({ key: 'auth.account.sessions.title', source: 'Sessions and devices' }),
    device: defineMessage({ key: 'auth.account.sessions.device', source: 'Device' }),
    location: defineMessage({ key: 'auth.account.sessions.location', source: 'Location' }),
    method: defineMessage({ key: 'auth.account.sessions.method', source: 'Signed in with' }),
    lastActive: defineMessage({ key: 'auth.account.sessions.last_active', source: 'Last active' }),
    signedIn: defineMessage({ key: 'auth.account.sessions.signed_in', source: 'Signed in' }),
    actions: defineMessage({ key: 'auth.account.sessions.actions', source: 'Actions' }),
    current: defineMessage({ key: 'auth.account.sessions.current', source: 'This device' }),
    activeNow: defineMessage({ key: 'auth.account.sessions.active_now', source: 'Active now' }),
    unknownDevice: defineMessage({
      key: 'auth.account.sessions.unknown_device',
      source: 'Unknown device',
    }),
    deviceLabel: defineMessage({
      key: 'auth.account.sessions.device_label',
      source: '{browser} on {os}',
    }),
    mfa: defineMessage({ key: 'auth.account.sessions.mfa', source: 'Two-step' }),
    signOut: defineMessage({ key: 'auth.account.sessions.sign_out', source: 'Sign out' }),
    signOutTitle: defineMessage({
      key: 'auth.account.sessions.sign_out_title',
      source: 'Sign this device out?',
    }),
    signOutBody: defineMessage({
      key: 'auth.account.sessions.sign_out_body',
      source: 'It will need to sign in again.',
    }),
    signOutOthers: defineMessage({
      key: 'auth.account.sessions.sign_out_others',
      source: 'Sign out of all other sessions',
    }),
    signOutOthersTitle: defineMessage({
      key: 'auth.account.sessions.sign_out_others_title',
      source: 'Sign out of all other sessions?',
    }),
    signOutOthersBody: defineMessage({
      key: 'auth.account.sessions.sign_out_others_body',
      source: 'Every device except this one will need to sign in again.',
    }),
    filterActive: defineMessage({ key: 'auth.account.sessions.filter_active', source: 'Active' }),
    filterEnded: defineMessage({
      key: 'auth.account.sessions.filter_ended',
      source: 'Ended (30 days)',
    }),
    filterLabel: defineMessage({
      key: 'auth.account.sessions.filter_label',
      source: 'Show sessions',
    }),
    onlyThis: defineMessage({
      key: 'auth.account.sessions.only_this',
      source: "You're only signed in on this device.",
    }),
    noneEnded: defineMessage({
      key: 'auth.account.sessions.none_ended',
      source: 'No sessions ended in the last 30 days.',
    }),
    renameTitle: defineMessage({
      key: 'auth.account.sessions.rename_title',
      source: 'Name this device',
    }),
    ended: defineMessage({ key: 'auth.account.sessions.ended', source: 'Ended {when}' }),
    tableLabel: defineMessage({
      key: 'auth.account.sessions.table_label',
      source: 'Sessions and devices',
    }),
  },
  profile: {
    title: defineMessage({ key: 'auth.account.profile.title', source: 'Profile' }),
    fullName: defineMessage({ key: 'auth.account.profile.full_name', source: 'Full name' }),
    scim: defineMessage({
      key: 'auth.account.profile.scim',
      source: 'Your name is managed by your organization.',
    }),
    email: defineMessage({ key: 'auth.account.profile.email', source: 'Email' }),
    unverified: defineMessage({ key: 'auth.account.profile.unverified', source: 'Not verified' }),
    phone: defineMessage({ key: 'auth.account.profile.phone', source: 'Phone' }),
    phoneInvalid: defineMessage({
      key: 'auth.account.profile.phone_invalid',
      source: 'Enter a valid phone number, like +38751234567.',
    }),
    language: defineMessage({
      key: 'auth.account.profile.language',
      source: 'Dashboard language',
    }),
    locale: defineMessage({ key: 'auth.account.profile.locale', source: 'Formatting locale' }),
    timezone: defineMessage({ key: 'auth.account.profile.timezone', source: 'Time zone' }),
    dateFormat: defineMessage({ key: 'auth.account.profile.date_format', source: 'Date format' }),
    dateLocale: defineMessage({
      key: 'auth.account.profile.date_locale',
      source: 'Follow the locale',
    }),
    dateIso: defineMessage({
      key: 'auth.account.profile.date_iso',
      source: 'Year first (2026-12-02)',
    }),
    dateUs: defineMessage({
      key: 'auth.account.profile.date_us',
      source: 'Month first (12/02/2026)',
    }),
    dateEu: defineMessage({
      key: 'auth.account.profile.date_eu',
      source: 'Day first (02.12.2026)',
    }),
    marketing: defineMessage({
      key: 'auth.account.profile.marketing',
      source: 'Send me product updates by email',
    }),
    saved: defineMessage({ key: 'auth.account.profile.saved', source: 'Profile saved.' }),
    unsaved: defineMessage({ key: 'auth.account.profile.unsaved', source: 'Unsaved changes' }),
    discard: defineMessage({ key: 'auth.account.profile.discard', source: 'Discard' }),
    conflict: defineMessage({
      key: 'auth.account.profile.conflict',
      source: 'This profile was changed elsewhere. Reload to see the latest.',
    }),
    reload: defineMessage({ key: 'auth.account.profile.reload', source: 'Reload' }),
  },
} as const;
