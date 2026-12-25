import { shopperHashOutdated, hashShopperPassword, verifyShopperPassword } from '@commerce/auth';
import {
  ApiError,
  customerError,
  encodePublicId,
  type customerConfirmAccount,
  type customerEmailChangeConfirm,
  type customerEmailChangeRequest,
  type customerPasswordChange,
  type customerPasswordResetConfirm,
  type customerPasswordResetRequest,
  type customerPasswordSet,
  type customerRegister,
  type customerResendConfirmation,
  type customerTokenCreate,
  type customerTokenRevoke,
  type customerTokenVerify,
} from '@commerce/contracts';
import { db, eq, newId, schema, sql } from '@commerce/db';
import { emit, environmentOf, invalid, writeAudit } from '../attributes/support.js';
import {
  CommittedFailure,
  type OperationContext,
  type OperationHandler,
} from '../gateway/handlers.js';
import { loadAccountSettings, type AccountSettings } from './account-settings.js';
import { assignSignupGroups, refreshMemberships } from './groups.js';
import { recordTimeline, uniqueViolation } from './lookup.js';
import { consumeToken, issueToken, linkFor } from './one-time-tokens.js';
import { wishlistHandlers } from './wishlists.js';
import type { ChannelLinks, CustomerDependencies } from './ports.js';
import { customerSnapshot, cus, presentStorefrontCustomer } from './present.js';
import { checkBirthDate, normalizeEmail, normalizePhone, textOrNull } from './rules.js';
import {
  SHOPPER_LIMITS,
  asCustomer,
  assertPasswordAllowed,
  assertRedirect,
  channelOrFail,
  consumeLimits,
  createLogin,
  credentialOf,
  customerById,
  dummyVerify,
  liveCustomerByEmail,
  lockDurationMinutes,
  loginOf,
  mailBuckets,
  proveEmail,
  setPassword,
  signInBuckets,
} from './shopper-accounts.js';
import {
  issueSession,
  revokeAllWithEvent,
  revokeSessions,
  verifySessionToken,
} from './shopper-sessions.js';

// F14 §9.5 storefront authentication (slice F14.3). Every refusal that could tell whether an email
// has an account answers the same way (BR-F14-18).

type CustomerRow = schema.CustomerRow;

const accepted = { accepted: true as const };
const invalidCredentials = () => customerError('INVALID_CREDENTIALS');

function signedInCustomer(context: OperationContext) {
  const customer = context.customer;
  if (!customer) throw customerError('CUSTOMER_TOKEN_INVALID');
  return customer;
}

export function authHandlers(deps: CustomerDependencies) {
  const wishlists = wishlistHandlers(deps);
  const production = (context: OperationContext) => environmentOf(context).kind === 'production';

  async function sendConfirmation(
    context: OperationContext,
    customer: CustomerRow,
    channel: ChannelLinks | null,
    redirectUrl: string | undefined,
  ): Promise<void> {
    const token = await issueToken({
      kind: 'email_confirmation',
      customerId: customer.id,
      target: customer.email,
      redirectUrl: redirectUrl ?? null,
      channelId: channel?.id ?? null,
      ip: context.request.ip,
      now: deps.now(),
    });
    await emit(context, 'customer.confirmation_requested', customer.id, {
      customer_id: cus(customer.id),
      email: customer.email,
      token,
      confirm_url: linkFor(
        'account_confirmation',
        channel,
        { token, email: customer.email },
        {
          redirectUrl: redirectUrl ?? null,
          production: production(context),
          locale: customer.locale,
        },
      ),
      channel_id: channel ? encodePublicId('chn', channel.id) : null,
      locale: customer.locale,
    });
  }

  async function signedIn(
    context: OperationContext,
    settings: AccountSettings,
    customer: CustomerRow,
    loginId: string,
    options: { method: schema.CustomerAuthMethod; rememberMe: boolean; channelId: string | null },
  ) {
    const tokens = await issueSession(deps, context, settings, {
      loginId,
      customerId: customer.id,
      method: options.method,
      rememberMe: options.rememberMe,
      channelId: options.channelId,
      ip: context.request.ip,
      userAgent: context.request.userAgent,
    });
    const fresh = (await customerById(customer.id, false)) ?? customer;
    return { ...tokens, customer: await presentStorefrontCustomer(fresh) };
  }

  /**
   * F20.11 the friend's code: used at once, or kept on the login until the email is proven, so
   * nobody collects welcome rewards with addresses that are not theirs.
   */
  async function signupReferral(
    context: OperationContext,
    customer: CustomerRow,
    loginId: string,
    code: string,
    channelId: string,
    options: { confirmFirst: boolean },
  ): Promise<'applied' | 'pending_confirmation' | 'not_applied'> {
    if (!options.confirmFirst) {
      const applied = await deps.signupReferrals.apply(context, {
        customerId: customer.id,
        code,
        channelId,
      });
      return applied ? 'applied' : 'not_applied';
    }
    if (!(await deps.signupReferrals.usable(code))) return 'not_applied';
    await db
      .update(schema.customerLogin)
      .set({ pending_referral: { code: code.trim(), channel_id: channelId } })
      .where(eq(schema.customerLogin.id, loginId));
    return 'pending_confirmation';
  }

  /** A token of `kinds` for a live customer whose email is still the token's target. */
  async function tokenCustomer(raw: string, kinds: readonly schema.CustomerTokenKind[]) {
    const token = await consumeToken(raw, kinds, deps.now());
    const customer = token.customer_id ? await customerById(token.customer_id) : undefined;
    if (!customer || (customer.status !== 'active' && customer.status !== 'disabled')) {
      throw customerError('INVALID_TOKEN', 'token');
    }
    if (customer.email.toLowerCase() !== token.target.toLowerCase()) {
      throw customerError('INVALID_TOKEN', 'token');
    }
    if (customer.status === 'disabled') throw customerError('ACCOUNT_DISABLED');
    return { token, customer };
  }

  return {
    register: (async (input, context) => {
      await consumeLimits(deps, context, [
        [`register:ip:${context.request.ip}`, SHOPPER_LIMITS.registerIp],
      ]);
      const environment = environmentOf(context);
      const settings = await loadAccountSettings(environment.id);
      if (!settings.password_login_enabled) throw customerError('METHOD_DISABLED');
      const email = normalizeEmail(input.email);
      const channel = await channelOrFail(deps, input.channel, 'channel');
      assertRedirect(input.redirect_url, settings);
      await assertPasswordAllowed(deps, settings, input.password, email, 'password');
      const fields: Partial<typeof schema.customer.$inferInsert> = {};
      if (input.first_name !== undefined) fields.first_name = textOrNull(input.first_name);
      if (input.last_name !== undefined) fields.last_name = textOrNull(input.last_name);
      if (input.phone !== undefined) {
        const phone = textOrNull(input.phone);
        fields.phone = phone === null ? null : normalizePhone(phone);
      }
      if (input.locale !== undefined) {
        if (!(await deps.references.isEnvironmentLocale(input.locale))) {
          throw invalid('locale', 'locale_not_enabled');
        }
        fields.locale = input.locale;
      }
      if (input.birth_date !== undefined) fields.birth_date = checkBirthDate(input.birth_date);
      if (input.gender !== undefined) fields.gender = input.gender;
      if (input.metadata !== undefined) fields.metadata = input.metadata;

      const existing = await liveCustomerByEmail(email);
      if (existing && !existing.is_guest_profile)
        throw customerError('EMAIL_ALREADY_REGISTERED', 'email');
      let customer: CustomerRow;
      if (existing) {
        // F14 §8.9: the account is created on the guest row and stays unusable until the email
        // is proven. A repeated registration replaces the unproven login.
        await db
          .delete(schema.customerLogin)
          .where(eq(schema.customerLogin.customer_id, existing.id));
        const actor = asCustomer(context, existing.id);
        const [updated] = await db
          .update(schema.customer)
          .set({
            ...Object.fromEntries(
              Object.entries(fields).filter(
                ([key]) => existing[key as keyof CustomerRow] === null || key === 'metadata',
              ),
            ),
            ...(fields.metadata ? { metadata: { ...existing.metadata, ...fields.metadata } } : {}),
            version: sql`${schema.customer.version} + 1`,
            updated_by_type: 'customer',
            updated_by_id: existing.id,
          })
          .where(eq(schema.customer.id, existing.id))
          .returning();
        customer = updated ?? existing;
        await writeAudit(deps.audit, actor, {
          operation: 'customer.register',
          action: 'update',
          resource: { type: 'customer', id: customer.id, display: customer.email },
          before: existing,
          after: customer,
        });
      } else {
        const id = newId();
        let row: CustomerRow | undefined;
        try {
          [row] = await db
            .insert(schema.customer)
            .values({
              ...fields,
              id,
              environment_id: environment.id,
              email,
              source: 'storefront_signup',
              signup_channel_id: channel.id,
              created_by_type: 'customer',
              created_by_id: id,
              updated_by_type: 'customer',
              updated_by_id: id,
            })
            .returning();
        } catch (error) {
          const mapped = uniqueViolation(error, 'email');
          if (mapped instanceof ApiError) throw customerError('EMAIL_ALREADY_REGISTERED', 'email');
          throw mapped;
        }
        if (!row) throw new ApiError({ code: 'INTERNAL' });
        customer = row;
        const actor = asCustomer(context, id);
        await recordTimeline(environment.id, id, 'account_created', actor, {
          data: { source: 'storefront_signup' },
        });
        await writeAudit(deps.audit, actor, {
          operation: 'customer.register',
          action: 'create',
          resource: { type: 'customer', id, display: email },
          after: customer,
        });
        await emit(actor, 'customer.created', id, await customerSnapshot(customer));
      }
      const actor = asCustomer(context, customer.id);
      // §5.7: static groups that take every new account; rules see the registered profile.
      // 03 C-28: a ticked box is email consent with its proof; an unticked one changes nothing.
      if (input.accepts_marketing === true) {
        await deps.marketingOptIn.capture(actor, {
          customer: { id: customer.id },
          source: 'signup_form',
          consentText: input.marketing_consent_text ?? null,
          channelId: channel.id,
        });
      }
      await assignSignupGroups(actor, customer.id);
      await refreshMemberships(actor, [customer.id], deps.now());
      const login = await createLogin(deps, customer, false);
      await setPassword(deps, login.id, input.password, deps.now());

      const claim = existing !== undefined;
      const requiresConfirmation = settings.require_email_confirmation || claim;
      if (requiresConfirmation)
        await sendConfirmation(actor, customer, channel, input.redirect_url);
      const canSignIn =
        !claim &&
        (!settings.require_email_confirmation || settings.allow_login_without_confirmation);
      const tokens = canSignIn
        ? await signedIn(actor, settings, customer, login.id, {
            method: 'password',
            rememberMe: true,
            channelId: channel.id,
          })
        : null;
      const presented = tokens?.customer ?? (await presentStorefrontCustomer(customer));
      const referral = input.referral_code
        ? await signupReferral(actor, customer, login.id, input.referral_code, channel.id, {
            confirmFirst: requiresConfirmation,
          })
        : null;
      return {
        customer: presented,
        requires_confirmation: requiresConfirmation,
        referral,
        tokens: tokens
          ? {
              token: tokens.token,
              expires_at: tokens.expires_at,
              absolute_expires_at: tokens.absolute_expires_at,
              session_id: tokens.session_id,
            }
          : null,
      };
    }) satisfies OperationHandler<typeof customerRegister>,

    confirmAccount: (async (input, context) => {
      const { token, customer } = await tokenCustomer(input.token, ['email_confirmation']);
      const login = await loginOf(customer.id);
      if (!login) throw customerError('INVALID_TOKEN', 'token');
      const actor = asCustomer(context, customer.id);
      const confirmed = await proveEmail(deps, actor, customer, login);
      const settings = await loadAccountSettings(environmentOf(context).id);
      const session = await signedIn(actor, settings, confirmed, login.id, {
        method: 'magic_link',
        rememberMe: true,
        channelId: token.channel_id,
      });
      const { customer: presented, ...tokens } = session;
      const merged = await wishlists.mergeAnonymous(
        context,
        customer.id,
        input.anonymous_wishlist_token,
      );
      return { customer: presented, tokens, wishlist_merge: merged };
    }) satisfies OperationHandler<typeof customerConfirmAccount>,

    resendConfirmation: (async (input, context) => {
      const settings = await loadAccountSettings(environmentOf(context).id);
      const channel = await channelOrFail(deps, input.channel, 'channel');
      assertRedirect(input.redirect_url, settings);
      let email: string;
      try {
        email = normalizeEmail(input.email);
      } catch {
        return accepted;
      }
      await consumeLimits(deps, context, mailBuckets(context.request.ip, email));
      const customer = await liveCustomerByEmail(email);
      if (customer?.status !== 'active') return accepted;
      const login = await loginOf(customer.id);
      if (!login || login.is_email_confirmed) return accepted;
      await sendConfirmation(
        asCustomer(context, customer.id),
        customer,
        channel,
        input.redirect_url,
      );
      return accepted;
    }) satisfies OperationHandler<typeof customerResendConfirmation>,

    tokenCreate: (async (input, context) => {
      await consumeLimits(
        deps,
        context,
        signInBuckets(context.request.ip, input.email.trim().toLowerCase()),
      );
      const environment = environmentOf(context);
      const settings = await loadAccountSettings(environment.id);
      if (!settings.password_login_enabled) throw customerError('METHOD_DISABLED');
      const channel = input.channel ? await channelOrFail(deps, input.channel, 'channel') : null;
      let email: string | undefined;
      try {
        email = normalizeEmail(input.email);
      } catch {
        email = undefined;
      }
      const customer = email ? await liveCustomerByEmail(email) : undefined;
      const login = customer ? await loginOf(customer.id) : undefined;
      const credential = login ? await credentialOf(login.id) : undefined;
      if (!customer || !login || !credential?.password_hash) {
        await dummyVerify(input.password);
        throw invalidCredentials();
      }
      const now = deps.now();
      const actor = asCustomer(context, customer.id);
      if (customer.login_locked_until && customer.login_locked_until > now) {
        await dummyVerify(input.password);
        throw invalidCredentials();
      }
      if (!(await verifyShopperPassword(credential.password_hash, input.password))) {
        const failures = customer.failed_login_count + 1;
        if (failures >= settings.lockout_threshold) {
          const minutes = await lockDurationMinutes(customer.id, settings.lockout_minutes, now);
          const until = new Date(now.getTime() + minutes * 60_000);
          await db
            .update(schema.customer)
            .set({ failed_login_count: 0, login_locked_until: until })
            .where(eq(schema.customer.id, customer.id));
          await recordTimeline(environment.id, customer.id, 'login_locked', actor, {
            data: { until: until.toISOString(), minutes },
          });
        } else {
          await db
            .update(schema.customer)
            .set({ failed_login_count: failures })
            .where(eq(schema.customer.id, customer.id));
        }
        // The counters must survive the refusal (BR-F14-19).
        throw new CommittedFailure(invalidCredentials());
      }
      if (customer.status === 'disabled') throw customerError('ACCOUNT_DISABLED');
      const unproven = customer.is_guest_profile || !login.is_email_confirmed;
      if (
        unproven &&
        (customer.is_guest_profile ||
          (settings.require_email_confirmation && !settings.allow_login_without_confirmation))
      ) {
        try {
          await consumeLimits(deps, context, mailBuckets(context.request.ip, customer.email));
          await sendConfirmation(actor, customer, channel, undefined);
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
        }
        throw new CommittedFailure(customerError('EMAIL_NOT_CONFIRMED'));
      }
      if (credential.must_change_password) {
        const token = await issueToken({
          kind: 'set_password',
          customerId: customer.id,
          target: customer.email,
          channelId: channel?.id ?? null,
          ip: context.request.ip,
          now,
        });
        throw new CommittedFailure(
          customerError('PASSWORD_CHANGE_REQUIRED', undefined, { set_password_token: token }),
        );
      }
      await db
        .update(schema.customerIdentity)
        .set({
          last_login_at: now,
          ...(shopperHashOutdated(credential.password_hash)
            ? {
                password_hash: await hashShopperPassword(input.password),
                password_algo: 'argon2id',
              }
            : {}),
        })
        .where(eq(schema.customerIdentity.id, credential.id));
      await db
        .update(schema.customer)
        .set({ login_locked_until: null })
        .where(eq(schema.customer.id, customer.id));
      const session = await signedIn(actor, settings, customer, login.id, {
        method: 'password',
        rememberMe: input.remember_me ?? true,
        channelId: channel?.id ?? null,
      });
      const merged = await wishlists.mergeAnonymous(
        context,
        customer.id,
        input.anonymous_wishlist_token,
      );
      return { ...session, wishlist_merge: merged };
    }) satisfies OperationHandler<typeof customerTokenCreate>,

    tokenVerify: (async (input) => {
      const session = await verifySessionToken(input.token, deps.now());
      if (!session) {
        return { valid: false, customer_id: null, expires_at: null, impersonation: null };
      }
      return {
        valid: true,
        customer_id: cus(session.customer_id),
        expires_at: session.expires_at.toISOString(),
        impersonation:
          session.kind === 'impersonation'
            ? { expires_at: session.absolute_expires_at.toISOString() }
            : null,
      };
    }) satisfies OperationHandler<typeof customerTokenVerify>,

    tokenRevoke: (async (input, context) => {
      const shopper = signedInCustomer(context);
      const actor = asCustomer(context, shopper.customerId);
      const all = input.all_sessions === true;
      const revoked = all
        ? await revokeAllWithEvent(actor, shopper.customerId, 'logout_all')
        : await revokeSessions(shopper.customerId, 'logout', { sessionId: shopper.sessionId });
      if (all && revoked > 0) {
        await recordTimeline(
          environmentOf(context).id,
          shopper.customerId,
          'sessions_revoked',
          actor,
          {
            data: { reason: 'logout_all', count: revoked },
          },
        );
      }
      await emit(actor, 'customer.signed_out', shopper.customerId, {
        customer_id: cus(shopper.customerId),
        all_sessions: all,
      });
      return { revoked };
    }) satisfies OperationHandler<typeof customerTokenRevoke>,

    passwordResetRequest: (async (input, context) => {
      const settings = await loadAccountSettings(environmentOf(context).id);
      const channel = await channelOrFail(deps, input.channel, 'channel');
      assertRedirect(input.redirect_url, settings);
      let email: string;
      try {
        email = normalizeEmail(input.email);
      } catch {
        return accepted;
      }
      await consumeLimits(deps, context, mailBuckets(context.request.ip, email));
      const customer = await liveCustomerByEmail(email);
      if (customer?.status !== 'active') return accepted;
      const login = await loginOf(customer.id);
      const credential = login ? await credentialOf(login.id) : undefined;
      if (!credential?.password_hash) return accepted;
      const actor = asCustomer(context, customer.id);
      const token = await issueToken({
        kind: 'password_reset',
        customerId: customer.id,
        target: customer.email,
        redirectUrl: input.redirect_url ?? null,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      await recordTimeline(
        environmentOf(context).id,
        customer.id,
        'password_reset_requested',
        actor,
      );
      await emit(actor, 'customer.password_reset_requested', customer.id, {
        customer_id: cus(customer.id),
        email: customer.email,
        token,
        reset_url: linkFor(
          'password_reset',
          channel,
          { token, email: customer.email },
          {
            redirectUrl: input.redirect_url ?? null,
            production: production(context),
            locale: customer.locale,
          },
        ),
        channel_id: encodePublicId('chn', channel.id),
        locale: customer.locale,
        requested_by: 'customer',
      });
      return accepted;
    }) satisfies OperationHandler<typeof customerPasswordResetRequest>,

    passwordResetConfirm: (async (input, context) => {
      const { token, customer } = await tokenCustomer(input.token, ['password_reset']);
      const login = await loginOf(customer.id);
      if (!login) throw customerError('INVALID_TOKEN', 'token');
      const settings = await loadAccountSettings(environmentOf(context).id);
      await assertPasswordAllowed(
        deps,
        settings,
        input.new_password,
        customer.email,
        'new_password',
      );
      const actor = asCustomer(context, customer.id);
      await setPassword(deps, login.id, input.new_password, deps.now());
      await db
        .update(schema.customer)
        .set({ login_locked_until: null, failed_login_count: 0 })
        .where(eq(schema.customer.id, customer.id));
      const proven = await proveEmail(deps, actor, customer, login);
      await revokeAllWithEvent(actor, customer.id, 'password_reset');
      await recordTimeline(environmentOf(context).id, customer.id, 'password_reset', actor);
      await writeAudit(deps.audit, actor, {
        operation: 'customer.password_reset_confirm',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(actor, 'customer.password_reset', customer.id, { customer_id: cus(customer.id) });
      return signedIn(actor, settings, proven, login.id, {
        method: 'password',
        rememberMe: true,
        channelId: token.channel_id,
      });
    }) satisfies OperationHandler<typeof customerPasswordResetConfirm>,

    passwordSet: (async (input, context) => {
      const { token, customer } = await tokenCustomer(input.token, ['set_password']);
      const settings = await loadAccountSettings(environmentOf(context).id);
      await assertPasswordAllowed(deps, settings, input.password, customer.email, 'password');
      const actor = asCustomer(context, customer.id);
      const login = (await loginOf(customer.id)) ?? (await createLogin(deps, customer, true));
      await setPassword(deps, login.id, input.password, deps.now());
      const proven = await proveEmail(deps, actor, customer, login);
      await recordTimeline(environmentOf(context).id, customer.id, 'password_set', actor);
      await writeAudit(deps.audit, actor, {
        operation: 'customer.password_set',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(actor, 'customer.password_set', customer.id, { customer_id: cus(customer.id) });
      return signedIn(actor, settings, proven, login.id, {
        method: 'password',
        rememberMe: true,
        channelId: token.channel_id,
      });
    }) satisfies OperationHandler<typeof customerPasswordSet>,

    passwordChange: (async (input, context) => {
      const shopper = signedInCustomer(context);
      if (shopper.kind === 'impersonation') throw customerError('IMPERSONATION_FORBIDDEN');
      const customer = await customerById(shopper.customerId);
      if (!customer) throw customerError('CUSTOMER_TOKEN_INVALID');
      const credential = await credentialOf(shopper.loginId);
      if (!credential?.password_hash) throw customerError('NO_PASSWORD_LOGIN');
      if (!(await verifyShopperPassword(credential.password_hash, input.old_password))) {
        throw customerError('INVALID_CREDENTIALS', 'old_password');
      }
      const settings = await loadAccountSettings(environmentOf(context).id);
      await assertPasswordAllowed(
        deps,
        settings,
        input.new_password,
        customer.email,
        'new_password',
      );
      const actor = asCustomer(context, customer.id);
      await setPassword(deps, shopper.loginId, input.new_password, deps.now());
      const [current] = await db
        .select({
          remember: schema.customerSession.remember_me,
          channel: schema.customerSession.channel_id,
        })
        .from(schema.customerSession)
        .where(eq(schema.customerSession.id, shopper.sessionId));
      await revokeAllWithEvent(actor, customer.id, 'password_changed');
      await recordTimeline(environmentOf(context).id, customer.id, 'password_changed', actor);
      await writeAudit(deps.audit, actor, {
        operation: 'customer.password_change',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(actor, 'customer.password_changed', customer.id, {
        customer_id: cus(customer.id),
      });
      return signedIn(actor, settings, customer, shopper.loginId, {
        method: 'password',
        rememberMe: current?.remember ?? true,
        channelId: current?.channel ?? null,
      });
    }) satisfies OperationHandler<typeof customerPasswordChange>,

    emailChangeRequest: (async (input, context) => {
      const shopper = signedInCustomer(context);
      if (shopper.kind === 'impersonation') throw customerError('IMPERSONATION_FORBIDDEN');
      const customer = await customerById(shopper.customerId);
      if (!customer) throw customerError('CUSTOMER_TOKEN_INVALID');
      const settings = await loadAccountSettings(environmentOf(context).id);
      const channel = await channelOrFail(deps, input.channel, 'channel');
      assertRedirect(input.redirect_url, settings);
      const newEmail = normalizeEmail(input.new_email, 'new_email');
      if (newEmail.toLowerCase() === customer.email.toLowerCase()) {
        throw invalid('new_email', 'same_as_current');
      }
      const credential = await credentialOf(shopper.loginId);
      if (!credential?.password_hash) throw customerError('NO_PASSWORD_LOGIN');
      if (!(await verifyShopperPassword(credential.password_hash, input.password))) {
        throw customerError('INVALID_CREDENTIALS', 'password');
      }
      await consumeLimits(deps, context, mailBuckets(context.request.ip, newEmail));
      // F14 §9.5: the requester is signed in and re-authenticated, so a taken address is named.
      if (await liveCustomerByEmail(newEmail, false)) {
        throw customerError('EMAIL_ALREADY_REGISTERED', 'new_email');
      }
      const actor = asCustomer(context, customer.id);
      const token = await issueToken({
        kind: 'email_change',
        customerId: customer.id,
        target: customer.email,
        newEmail,
        redirectUrl: input.redirect_url ?? null,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      await recordTimeline(
        environmentOf(context).id,
        customer.id,
        'email_change_requested',
        actor,
        {
          data: { new_email: newEmail },
        },
      );
      await emit(actor, 'customer.email_change_requested', customer.id, {
        customer_id: cus(customer.id),
        new_email: newEmail,
        token,
        confirm_url: linkFor(
          'email_change_confirmation',
          channel,
          { token },
          {
            redirectUrl: input.redirect_url ?? null,
            production: production(context),
            locale: customer.locale,
          },
        ),
      });
      return accepted;
    }) satisfies OperationHandler<typeof customerEmailChangeRequest>,

    emailChangeConfirm: (async (input, context) => {
      const { token, customer } = await tokenCustomer(input.token, ['email_change']);
      const newEmail = token.new_email;
      const login = await loginOf(customer.id);
      if (!newEmail || !login) throw customerError('INVALID_TOKEN', 'token');
      if (await liveCustomerByEmail(newEmail, false)) {
        throw customerError('EMAIL_ALREADY_REGISTERED', 'email');
      }
      const environment = environmentOf(context);
      const actor = asCustomer(context, customer.id);
      let updated: CustomerRow | undefined;
      try {
        [updated] = await db
          .update(schema.customer)
          .set({
            email: newEmail,
            is_email_confirmed: true,
            email_confirmed_at: deps.now(),
            version: sql`${schema.customer.version} + 1`,
            updated_by_type: 'customer',
            updated_by_id: customer.id,
          })
          .where(eq(schema.customer.id, customer.id))
          .returning();
      } catch (error) {
        const mapped = uniqueViolation(error, 'email');
        if (mapped instanceof ApiError) throw customerError('EMAIL_ALREADY_REGISTERED', 'email');
        throw mapped;
      }
      if (!updated) throw customerError('INVALID_TOKEN', 'token');
      // 06 AU-26: the login email always equals the customer email.
      await db
        .update(schema.customerLogin)
        .set({ email: newEmail, is_email_confirmed: true })
        .where(eq(schema.customerLogin.id, login.id));
      await revokeAllWithEvent(actor, customer.id, 'email_changed');
      await recordTimeline(environment.id, customer.id, 'email_changed', actor, {
        data: { previous_email: customer.email, new_email: newEmail },
      });
      await writeAudit(deps.audit, actor, {
        operation: 'customer.email_change_confirm',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: newEmail },
        before: customer,
        after: updated,
      });
      await emit(actor, 'customer.email_changed', customer.id, {
        customer_id: cus(customer.id),
        previous_email: customer.email,
        new_email: newEmail,
      });
      await emit(actor, 'customer.updated', customer.id, await customerSnapshot(updated), {
        email: [customer.email, newEmail],
      });
      const settings = await loadAccountSettings(environment.id);
      return signedIn(actor, settings, updated, login.id, {
        method: 'magic_link',
        rememberMe: true,
        channelId: token.channel_id,
      });
    }) satisfies OperationHandler<typeof customerEmailChangeConfirm>,
  };
}
