// F14 §9.5 storefront authentication and the §9.2/§9.3 admin operations around it (slice F14.3):
// register, confirm, session tokens, password reset/set/change, email change, account settings,
// and the staff actions that send links, unlock and revoke sessions. Sessions are Better Auth's
// server-side rows with one opaque bearer token (06 §6). Handlers: apps/api/src/customers.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { CustomerAddressSchema, CustomerSchema, CUSTOMER_GENDER_VALUES } from './customer.js';
import { registry } from './registry.js';

const Json = z.record(z.string(), z.unknown());
/** `cus_…`, `email:<address>` or `ext:<external_reference>`. */
const Reference = z.string().min(1).max(300);
const Email = z.string().min(3).max(320);
/** Long enough for any policy; the policy itself is checked by the handler (BR-F14-17). */
const Password = z.string().min(1).max(4096);
const OneTimeToken = z.string().min(16).max(200);
const RedirectUrl = z.string().min(1).max(2048);
/** `chn_…`: the channel whose branding and URL templates the emailed links use. */
const ChannelRef = z.string().min(1).max(100);

/** F14 §9.1 storefront representation: no staff notes, tags, stats or private metadata. */
export const StorefrontCustomerSchema = z.object({
  id: z.string(),
  email: z.string(),
  is_email_confirmed: z.boolean(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  phone: z.string().nullable(),
  is_phone_confirmed: z.boolean(),
  locale: z.string().nullable(),
  birth_date: z.string().nullable(),
  gender: z.enum(CUSTOMER_GENDER_VALUES).nullable(),
  is_guest_profile: z.boolean(),
  company_name: z.string().nullable(),
  vat_id: z.string().nullable(),
  default_billing_address: CustomerAddressSchema.nullable(),
  default_shipping_address: CustomerAddressSchema.nullable(),
  orders_count: z.number().int(),
  last_login_at: z.iso.datetime().nullable(),
  metadata: Json,
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
});
export type StorefrontCustomer = z.infer<typeof StorefrontCustomerSchema>;

/** F14 §9.5 `SessionToken` (06 §6, was `TokenPair`). */
export const SessionTokenSchema = z.object({
  token: z.string(),
  expires_at: z.iso.datetime(),
  absolute_expires_at: z.iso.datetime(),
  session_id: z.string(),
});
export type SessionToken = z.infer<typeof SessionTokenSchema>;

/** What the sign-in merged of the anonymous wishlist (F14 §8.10). */
const WishlistMerge = z
  .object({
    wishlist_id: z.string(),
    items_moved: z.number().int(),
    items_dropped: z.number().int(),
  })
  .nullable()
  .optional();
const SignedIn = SessionTokenSchema.extend({
  customer: StorefrontCustomerSchema,
  wishlist_merge: WishlistMerge,
});
const Accepted = z.object({ accepted: z.literal(true) });

export const customerRegister = registry.define({
  name: 'customer.register',
  surface: 'storefront',
  kind: 'action',
  title: 'Register a customer account',
  summary:
    'Creates a registered account with a password. A `referral_code` of a friend (F20) is used at once, or when the email is confirmed if that comes first; a code that cannot be used never stops the registration. When the email belongs to a guest profile, the account is created on that profile and stays unusable until the email is confirmed. Session tokens are returned only when the store allows sign-in before confirmation. The confirmation link goes out through the customer.confirmation_requested event.',
  input: z.object({
    email: Email,
    password: Password,
    first_name: z.string().max(256).optional(),
    last_name: z.string().max(256).optional(),
    phone: z.string().max(40).optional(),
    locale: z.string().min(2).max(35).optional(),
    birth_date: z.string().max(10).optional(),
    gender: z.enum(CUSTOMER_GENDER_VALUES).optional(),
    accepts_marketing: z.boolean().optional(),
    /** The words next to the ticked box, kept as the proof of consent (03 C-28). */
    marketing_consent_text: z.string().min(1).max(2000).optional(),
    redirect_url: RedirectUrl.optional(),
    channel: ChannelRef,
    metadata: Json.optional(),
    anonymous_wishlist_token: z.string().max(200).optional(),
    referral_code: z.string().min(1).max(32).optional(),
    captcha_token: z.string().max(4096).optional(),
  }),
  output: z.object({
    customer: StorefrontCustomerSchema,
    requires_confirmation: z.boolean(),
    tokens: SessionTokenSchema.nullable(),
    /** What happened with `referral_code`; null without one. */
    referral: z.enum(['applied', 'pending_confirmation', 'not_applied']).nullable().optional(),
  }),
  permissions: [],
});

export const customerConfirmAccount = registry.define({
  name: 'customer.confirm_account',
  surface: 'storefront',
  kind: 'action',
  title: 'Confirm a customer account',
  summary:
    'Consumes the emailed confirmation token: the email is confirmed (a guest profile becomes a registered account) and a session starts.',
  input: z.object({
    token: OneTimeToken,
    anonymous_wishlist_token: z.string().max(200).optional(),
  }),
  output: z.object({
    customer: StorefrontCustomerSchema,
    tokens: SessionTokenSchema,
    wishlist_merge: WishlistMerge,
  }),
  permissions: [],
});

export const customerResendConfirmation = registry.define({
  name: 'customer.resend_confirmation',
  surface: 'storefront',
  kind: 'action',
  title: 'Resend the confirmation email',
  summary:
    'Always answers accepted, whether or not the email has an unconfirmed account (no account enumeration).',
  input: z.object({ email: Email, channel: ChannelRef, redirect_url: RedirectUrl.optional() }),
  output: Accepted,
  permissions: [],
});

export const customerTokenCreate = registry.define({
  name: 'customer.token_create',
  surface: 'storefront',
  kind: 'action',
  title: 'Sign in with email and password',
  summary:
    'Returns a session token. A wrong email, a wrong password and a locked account all answer INVALID_CREDENTIALS. Send the token as X-Customer-Token on later requests.',
  input: z.object({
    email: Email,
    password: Password,
    remember_me: z.boolean().optional(),
    channel: ChannelRef.optional(),
    anonymous_wishlist_token: z.string().max(200).optional(),
    checkout_id: z.string().max(100).optional(),
    captcha_token: z.string().max(4096).optional(),
  }),
  output: SignedIn,
  permissions: [],
});

export const customerTokenVerify = registry.define({
  name: 'customer.token_verify',
  surface: 'storefront',
  kind: 'read_action',
  title: 'Verify a customer session token',
  summary:
    'For storefront servers (06 AU-22): whether a session token is valid now, for which customer and until when. Using it does not extend the session.',
  input: z.object({ token: z.string().min(1).max(200) }),
  output: z.object({
    valid: z.boolean(),
    customer_id: z.string().nullable(),
    expires_at: z.iso.datetime().nullable(),
    impersonation: z.object({ expires_at: z.iso.datetime() }).nullable(),
  }),
  permissions: [],
});

export const customerTokenRevoke = registry.define({
  name: 'customer.token_revoke',
  surface: 'storefront',
  kind: 'action',
  title: 'Sign out',
  summary:
    'Ends the session of the X-Customer-Token, or every session of the customer with `all_sessions`. The token never works again.',
  input: z.object({ all_sessions: z.boolean().optional() }),
  output: z.object({ revoked: z.number().int() }),
  permissions: [],
});

export const customerPasswordResetRequest = registry.define({
  name: 'customer.password_reset_request',
  surface: 'storefront',
  kind: 'action',
  title: 'Request a password reset',
  summary:
    'Always answers accepted (no account enumeration). An account with a password gets a reset link through the customer.password_reset_requested event.',
  input: z.object({ email: Email, channel: ChannelRef, redirect_url: RedirectUrl.optional() }),
  output: Accepted,
  permissions: [],
});

export const customerPasswordResetConfirm = registry.define({
  name: 'customer.password_reset_confirm',
  surface: 'storefront',
  kind: 'action',
  title: 'Reset the password',
  summary:
    'Consumes a reset token, sets the new password, ends every session of the customer and starts a new one.',
  input: z.object({ token: OneTimeToken, new_password: Password }),
  output: SignedIn,
  permissions: [],
});

export const customerPasswordSet = registry.define({
  name: 'customer.password_set',
  surface: 'storefront',
  kind: 'action',
  title: 'Set a password from an invitation',
  summary:
    'Consumes a set-password token sent by staff: the customer gets a password, the email counts as confirmed, a guest profile becomes a registered account, and a session starts.',
  input: z.object({ token: OneTimeToken, password: Password }),
  output: SignedIn,
  permissions: [],
});

export const customerPasswordChange = registry.define({
  name: 'customer.password_change',
  surface: 'storefront',
  kind: 'action',
  title: 'Change the password',
  summary:
    'Needs the X-Customer-Token and the current password. Every other session ends; a new session token is returned.',
  input: z.object({ old_password: Password, new_password: Password }),
  output: SignedIn,
  permissions: [],
});

export const customerEmailChangeRequest = registry.define({
  name: 'customer.email_change_request',
  surface: 'storefront',
  kind: 'action',
  title: 'Request an email change',
  summary:
    'Needs the X-Customer-Token and the password. The confirmation link goes to the new address (customer.email_change_requested); the email changes only when it is confirmed.',
  input: z.object({
    new_email: Email,
    password: Password,
    channel: ChannelRef,
    redirect_url: RedirectUrl.optional(),
  }),
  output: Accepted,
  permissions: [],
});

export const customerEmailChangeConfirm = registry.define({
  name: 'customer.email_change_confirm',
  surface: 'storefront',
  kind: 'action',
  title: 'Confirm an email change',
  summary:
    'Consumes the email-change token: the account moves to the new address, every session ends and a new one starts.',
  input: z.object({ token: OneTimeToken }),
  output: SignedIn,
  permissions: [],
});

// ---------------------------------------------------------------------------------------------
// Admin: account settings (§9.3) and staff actions on sign-in (§9.2).

export const CustomerAccountSettingsSchema = z.object({
  password_login_enabled: z.boolean(),
  password_min_length: z.number().int(),
  password_check_breached: z.boolean(),
  require_email_confirmation: z.boolean(),
  allow_login_without_confirmation: z.boolean(),
  create_guest_profiles: z.boolean(),
  guest_claim_mode: z.enum(['on_confirmation', 'disabled']),
  session_ttl_days: z.number().int(),
  session_absolute_days: z.number().int(),
  session_ttl_without_remember_hours: z.number().int(),
  lockout_threshold: z.number().int(),
  lockout_minutes: z.number().int(),
  allowed_redirect_urls: z.array(z.string()),
  account_deletion_path: z.string(),
  account_deletion_grace_days: z.number().int(),
  gdpr_export_link_ttl_days: z.number().int(),
  version: z.number().int(),
  updated_at: z.iso.datetime().nullable(),
});
export type CustomerAccountSettings = z.infer<typeof CustomerAccountSettingsSchema>;

export const customerAccountSettingsGet = registry.define({
  name: 'customer_account_settings.get',
  surface: 'admin',
  kind: 'read_action',
  title: 'Get customer account settings',
  summary: 'Sign-in, password, session and guest-profile settings of the storefront accounts.',
  input: z.object({}),
  output: CustomerAccountSettingsSchema,
  permissions: ['settings:read'],
  http: { method: 'GET', path: '/customer-account-settings' },
});

export const customerAccountSettingsUpdate = registry.define({
  name: 'customer_account_settings.update',
  surface: 'admin',
  kind: 'action',
  title: 'Update customer account settings',
  summary:
    'Changes the storefront account settings. Session lifetimes apply to sessions created afterwards. Redirect URLs must be https (http only for localhost outside production).',
  input: z.object({
    password_login_enabled: z.boolean().optional(),
    password_min_length: z.number().int().min(8).max(64).optional(),
    password_check_breached: z.boolean().optional(),
    require_email_confirmation: z.boolean().optional(),
    allow_login_without_confirmation: z.boolean().optional(),
    create_guest_profiles: z.boolean().optional(),
    guest_claim_mode: z.enum(['on_confirmation', 'disabled']).optional(),
    session_ttl_days: z.number().int().min(1).max(90).optional(),
    session_absolute_days: z.number().int().min(1).max(365).optional(),
    session_ttl_without_remember_hours: z.number().int().min(1).max(168).optional(),
    lockout_threshold: z.number().int().min(3).max(50).optional(),
    lockout_minutes: z.number().int().min(1).max(1440).optional(),
    allowed_redirect_urls: z.array(z.string().min(1).max(2048)).max(50).optional(),
    account_deletion_path: z.string().min(1).max(200).optional(),
    account_deletion_grace_days: z.number().int().min(0).max(90).optional(),
    gdpr_export_link_ttl_days: z.number().int().min(1).max(7).optional(),
    expected_version: z.number().int().optional(),
  }),
  output: CustomerAccountSettingsSchema,
  permissions: ['customers:configure'],
  http: { method: 'PATCH', path: '/customer-account-settings' },
  supportsExpectedVersion: true,
  idempotent: true,
});

const SendLinkInput = z.object({ id: Reference, channel_id: ChannelRef });

export const customerSendPasswordReset = registry.define({
  name: 'customer.send_password_reset',
  surface: 'admin',
  kind: 'action',
  title: 'Send a password-reset link',
  summary:
    'Issues a password-reset token for a customer with a password; the link goes out through customer.password_reset_requested.',
  input: SendLinkInput,
  output: Accepted,
  permissions: ['customers:write'],
  externalEffects: true,
});

export const customerSendSetPassword = registry.define({
  name: 'customer.send_set_password',
  surface: 'admin',
  kind: 'action',
  title: 'Invite a customer to set a password',
  summary:
    'Issues a set-password token (valid 7 days); the link goes out through customer.set_password_requested. Accepting it confirms the email.',
  input: SendLinkInput,
  output: Accepted,
  permissions: ['customers:write'],
  externalEffects: true,
});

export const customerSendConfirmation = registry.define({
  name: 'customer.send_confirmation',
  surface: 'admin',
  kind: 'action',
  title: 'Resend the confirmation link',
  summary: 'Issues a new email-confirmation token for a registered, unconfirmed account.',
  input: SendLinkInput,
  output: Accepted,
  permissions: ['customers:write'],
  externalEffects: true,
});

export const customerConfirmEmailManually = registry.define({
  name: 'customer.confirm_email_manually',
  surface: 'admin',
  kind: 'action',
  title: 'Confirm an email manually',
  summary:
    'Marks the email as confirmed without a link, for example after support verified it by phone. A reason is required.',
  input: z.object({ id: Reference, reason: z.string().min(1).max(500) }),
  output: CustomerSchema,
  permissions: ['customers:write'],
});

export const CustomerSessionSchema = z.object({
  id: z.string(),
  kind: z.enum(['standard', 'impersonation']),
  auth_method: z.string(),
  device_label: z.string().nullable(),
  ip_address: z.string().nullable(),
  last_ip_address: z.string().nullable(),
  channel_id: z.string().nullable(),
  created_at: z.iso.datetime(),
  last_used_at: z.iso.datetime(),
  expires_at: z.iso.datetime(),
  absolute_expires_at: z.iso.datetime(),
});
export type CustomerSession = z.infer<typeof CustomerSessionSchema>;

export const customerSessionsList = registry.define({
  name: 'customer.sessions_list',
  surface: 'admin',
  kind: 'read_action',
  title: "List a customer's sessions",
  summary: 'The active sign-in sessions of a customer: device, IP, method and lifetimes.',
  input: z.object({ id: Reference }),
  output: z.object({ items: z.array(CustomerSessionSchema) }),
  permissions: ['customers:read'],
});

export const customerSessionsRevoke = registry.define({
  name: 'customer.sessions_revoke',
  surface: 'admin',
  kind: 'action',
  title: "End a customer's sessions",
  summary: 'Ends one session (`session_id`) or every session of the customer, at once.',
  input: z.object({ id: Reference, session_id: z.string().min(1).max(100).optional() }),
  output: z.object({ revoked: z.number().int() }),
  permissions: ['customers:write'],
  destructive: true,
  idempotent: true,
});

export const customerUnlock = registry.define({
  name: 'customer.unlock',
  surface: 'admin',
  kind: 'action',
  title: 'Unlock password sign-in',
  summary: 'Clears the lockout after repeated failed password attempts.',
  input: z.object({ id: Reference }),
  output: CustomerSchema,
  permissions: ['customers:write'],
  idempotent: true,
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1). 🔑 events carry a one-time secret: `sensitive`, so a webhook endpoint gets them
// only through an exact subscription.

const CUS = 'cus_2KqX7mQ2nWc9RtYb1KzLpE';
const CHN = 'chn_2KqX7mQ2nWc9RtYb1KzLpE';
const idOnly = (type: string, description: string) =>
  eventRegistry.define({
    type,
    emitterModule: 'F14',
    subjectType: 'customer',
    description,
    data: z.object({ customer_id: z.string() }),
    sample: { customer_id: CUS },
    requiredPermission: 'customers:read',
  });

export const customerConfirmationRequested = eventRegistry.define({
  type: 'customer.confirmation_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'A confirmation link was issued (sign-up, resend or staff). F19 sends it; carries the one-time token.',
  data: z.object({
    customer_id: z.string(),
    email: z.string(),
    token: z.string(),
    confirm_url: z.string().nullable(),
    channel_id: z.string().nullable(),
    locale: z.string().nullable(),
  }),
  sample: {
    customer_id: CUS,
    email: 'anna@example.com',
    token: 'Q2xJ3sample',
    confirm_url: 'https://shop.example.com/account/confirm?token=Q2xJ3sample',
    channel_id: CHN,
    locale: 'bs',
  },
  requiredPermission: 'customers:write',
  containsPii: true,
  sensitive: true,
});
export const customerAccountConfirmed = idOnly(
  'customer.account_confirmed',
  'A customer confirmed the email address (link, staff, or a set-password invitation).',
);
export const customerAccountClaimed = eventRegistry.define({
  type: 'customer.account_claimed',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'A guest profile became a registered account after the email was proven.',
  data: z.object({ customer_id: z.string(), orders_linked: z.number().int() }),
  sample: { customer_id: CUS, orders_linked: 3 },
  requiredPermission: 'customers:read',
});
export const customerSignedIn = eventRegistry.define({
  type: 'customer.signed_in',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'A customer signed in (any method).',
  data: z.object({
    customer_id: z.string(),
    method: z.string(),
    channel_id: z.string().nullable(),
    new_device: z.boolean(),
    impersonation: z.boolean(),
  }),
  sample: {
    customer_id: CUS,
    method: 'password',
    channel_id: CHN,
    new_device: false,
    impersonation: false,
  },
  requiredPermission: 'customers:read',
});
export const customerSignedOut = eventRegistry.define({
  type: 'customer.signed_out',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'A customer signed out.',
  data: z.object({ customer_id: z.string(), all_sessions: z.boolean() }),
  sample: { customer_id: CUS, all_sessions: false },
  requiredPermission: 'customers:read',
  webhookSubscribable: false,
});
export const customerPasswordResetRequested = eventRegistry.define({
  type: 'customer.password_reset_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'A password-reset link was issued by the shopper or by staff. F19 sends it; carries the one-time token.',
  data: z.object({
    customer_id: z.string(),
    email: z.string(),
    token: z.string(),
    reset_url: z.string().nullable(),
    channel_id: z.string().nullable(),
    locale: z.string().nullable(),
    requested_by: z.enum(['customer', 'staff']),
  }),
  sample: {
    customer_id: CUS,
    email: 'anna@example.com',
    token: 'Q2xJ3sample',
    reset_url: 'https://shop.example.com/account/reset?token=Q2xJ3sample',
    channel_id: CHN,
    locale: 'bs',
    requested_by: 'customer',
  },
  requiredPermission: 'customers:write',
  containsPii: true,
  sensitive: true,
});
export const customerSetPasswordRequested = eventRegistry.define({
  type: 'customer.set_password_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'Staff invited a customer to set a password. F19 sends it; carries the token.',
  data: z.object({
    customer_id: z.string(),
    email: z.string(),
    token: z.string(),
    set_password_url: z.string().nullable(),
    channel_id: z.string().nullable(),
  }),
  sample: {
    customer_id: CUS,
    email: 'anna@example.com',
    token: 'Q2xJ3sample',
    set_password_url: 'https://shop.example.com/account/set-password?token=Q2xJ3sample',
    channel_id: CHN,
  },
  requiredPermission: 'customers:write',
  containsPii: true,
  sensitive: true,
});
export const customerEmailChangeRequested = eventRegistry.define({
  type: 'customer.email_change_requested',
  emitterModule: 'F14',
  subjectType: 'customer',
  description:
    'A customer asked to move the account to a new email. F19 sends the link to the new address.',
  data: z.object({
    customer_id: z.string(),
    new_email: z.string(),
    token: z.string(),
    confirm_url: z.string().nullable(),
  }),
  sample: {
    customer_id: CUS,
    new_email: 'anna.new@example.com',
    token: 'Q2xJ3sample',
    confirm_url: 'https://shop.example.com/account/email?token=Q2xJ3sample',
  },
  requiredPermission: 'customers:write',
  containsPii: true,
  sensitive: true,
});
export const customerPasswordChanged = idOnly(
  'customer.password_changed',
  'A signed-in customer changed the password; F19 sends a security notice.',
);
export const customerPasswordReset = idOnly(
  'customer.password_reset',
  'A customer reset the password with an emailed link; every session ended.',
);
export const customerPasswordSetEvent = idOnly(
  'customer.password_set',
  'A customer set a password from a staff invitation.',
);
export const customerSessionsRevoked = eventRegistry.define({
  type: 'customer.sessions_revoked',
  emitterModule: 'F14',
  subjectType: 'customer',
  description: 'Sessions of a customer were ended by staff or by the customer.',
  data: z.object({ customer_id: z.string(), reason: z.string(), count: z.number().int() }),
  sample: { customer_id: CUS, reason: 'staff_revoked', count: 2 },
  requiredPermission: 'customers:read',
});
export const customerAccountSettingsUpdated = eventRegistry.define({
  type: 'customer_account_settings.updated',
  emitterModule: 'F14',
  subjectType: 'customer_account_settings',
  description: 'The storefront account settings of the environment changed.',
  data: CustomerAccountSettingsSchema,
  sample: {
    password_login_enabled: true,
    password_min_length: 8,
    password_check_breached: true,
    require_email_confirmation: true,
    allow_login_without_confirmation: true,
    create_guest_profiles: true,
    guest_claim_mode: 'on_confirmation',
    session_ttl_days: 30,
    session_absolute_days: 90,
    session_ttl_without_remember_hours: 24,
    lockout_threshold: 10,
    lockout_minutes: 15,
    allowed_redirect_urls: [],
    account_deletion_path: '/account/delete/confirm',
    account_deletion_grace_days: 14,
    gdpr_export_link_ttl_days: 7,
    version: 2,
    updated_at: '2026-12-08T10:00:00.000Z',
  },
  requiredPermission: 'settings:read',
});
