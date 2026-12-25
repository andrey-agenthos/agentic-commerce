import {
  ApiError,
  customerError,
  decodePublicId,
  encodePublicId,
  type customerConfirmEmailManually,
  type customerSendConfirmation,
  type customerSendPasswordReset,
  type customerSendSetPassword,
  type customerSessionsList,
  type customerSessionsRevoke,
  type customerUnlock,
} from '@commerce/contracts';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { actorColumns, assertEditable, findCustomer, recordTimeline } from './lookup.js';
import { issueToken, linkFor } from './one-time-tokens.js';
import type { CustomerDependencies } from './ports.js';
import { cus, customerSnapshot, presentCustomers } from './present.js';
import { channelOrFail, credentialOf, loginOf } from './shopper-accounts.js';
import { presentSession, revokeAllWithEvent, revokeSessions } from './shopper-sessions.js';

// F14 §9.2 staff actions around storefront sign-in (slice F14.3): send links, confirm an email
// manually, list and end sessions, unlock.

type CustomerRow = schema.CustomerRow;
const accepted = { accepted: true as const };

async function present(row: CustomerRow) {
  const [presented] = await presentCustomers([row]);
  if (!presented) throw new ApiError({ code: 'INTERNAL' });
  return presented;
}

export function accountAdminHandlers(deps: CustomerDependencies) {
  const production = (context: OperationContext) => environmentOf(context).kind === 'production';

  async function activeCustomer(ref: string, context: OperationContext) {
    const customer = await findCustomer(environmentOf(context).id, ref, {
      lock: true,
      field: 'id',
    });
    assertEditable(customer);
    if (customer.status !== 'active') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { reason: 'customer_not_active', status: customer.status },
      });
    }
    return customer;
  }

  return {
    sendPasswordReset: (async (input, context) => {
      const customer = await activeCustomer(input.id, context);
      const channel = await channelOrFail(deps, input.channel_id, 'channel_id');
      const login = await loginOf(customer.id);
      const credential = login ? await credentialOf(login.id) : undefined;
      if (!credential?.password_hash) throw customerError('NO_PASSWORD_LOGIN', 'id');
      const token = await issueToken({
        kind: 'password_reset',
        customerId: customer.id,
        target: customer.email,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      await recordTimeline(
        environmentOf(context).id,
        customer.id,
        'password_reset_sent_by_staff',
        context,
      );
      await writeAudit(deps.audit, context, {
        operation: 'customer.send_password_reset',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(context, 'customer.password_reset_requested', customer.id, {
        customer_id: cus(customer.id),
        email: customer.email,
        token,
        reset_url: linkFor(
          'password_reset',
          channel,
          { token, email: customer.email },
          { production: production(context), locale: customer.locale },
        ),
        channel_id: encodePublicId('chn', channel.id),
        locale: customer.locale,
        requested_by: 'staff',
      });
      return accepted;
    }) satisfies OperationHandler<typeof customerSendPasswordReset>,

    sendSetPassword: (async (input, context) => {
      const customer = await activeCustomer(input.id, context);
      const channel = await channelOrFail(deps, input.channel_id, 'channel_id');
      const token = await issueToken({
        kind: 'set_password',
        customerId: customer.id,
        target: customer.email,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.send_set_password',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(context, 'customer.set_password_requested', customer.id, {
        customer_id: cus(customer.id),
        email: customer.email,
        token,
        set_password_url: linkFor(
          'password_set',
          channel,
          { token, email: customer.email },
          { production: production(context), locale: customer.locale },
        ),
        channel_id: encodePublicId('chn', channel.id),
      });
      return accepted;
    }) satisfies OperationHandler<typeof customerSendSetPassword>,

    sendConfirmation: (async (input, context) => {
      const customer = await activeCustomer(input.id, context);
      const channel = await channelOrFail(deps, input.channel_id, 'channel_id');
      const login = await loginOf(customer.id);
      if (!login) throw customerError('NO_PASSWORD_LOGIN', 'id');
      if (login.is_email_confirmed && customer.is_email_confirmed) {
        throw customerError('ALREADY_CONFIRMED', 'id');
      }
      const token = await issueToken({
        kind: 'email_confirmation',
        customerId: customer.id,
        target: customer.email,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.send_confirmation',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
      });
      await emit(context, 'customer.confirmation_requested', customer.id, {
        customer_id: cus(customer.id),
        email: customer.email,
        token,
        confirm_url: linkFor(
          'account_confirmation',
          channel,
          { token, email: customer.email },
          { production: production(context), locale: customer.locale },
        ),
        channel_id: encodePublicId('chn', channel.id),
        locale: customer.locale,
      });
      return accepted;
    }) satisfies OperationHandler<typeof customerSendConfirmation>,

    confirmEmailManually: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      assertEditable(customer);
      if (customer.is_email_confirmed) throw customerError('ALREADY_CONFIRMED', 'id');
      const [updated] = await db
        .update(schema.customer)
        .set({
          is_email_confirmed: true,
          email_confirmed_at: deps.now(),
          version: sql`${schema.customer.version} + 1`,
          ...actorColumns(context),
        })
        .where(eq(schema.customer.id, customer.id))
        .returning();
      if (!updated) throw notFound('id');
      const [login] = await db
        .select({ pending_referral: schema.customerLogin.pending_referral })
        .from(schema.customerLogin)
        .where(eq(schema.customerLogin.customer_id, customer.id));
      await db
        .update(schema.customerLogin)
        .set({ is_email_confirmed: true, pending_referral: null })
        .where(eq(schema.customerLogin.customer_id, customer.id));
      // F20.11: the friend's code given at registration waited for the confirmation.
      if (login?.pending_referral) {
        await deps.signupReferrals.apply(context, {
          customerId: customer.id,
          code: login.pending_referral.code,
          channelId: login.pending_referral.channel_id,
        });
      }
      await recordTimeline(environment.id, customer.id, 'account_confirmed', context, {
        data: { manual: true, reason: input.reason },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.confirm_email_manually',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
        before: customer,
        after: updated,
        context: { reason: input.reason },
      });
      await emit(context, 'customer.account_confirmed', customer.id, {
        customer_id: cus(customer.id),
      });
      await emit(context, 'customer.updated', customer.id, await customerSnapshot(updated), {
        is_email_confirmed: [false, true],
      });
      return present(updated);
    }) satisfies OperationHandler<typeof customerConfirmEmailManually>,

    sessionsList: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { field: 'id' });
      const rows = await db
        .select()
        .from(schema.customerSession)
        .where(
          and(
            eq(schema.customerSession.customer_id, customer.id),
            sql`${schema.customerSession.revoked_at} is null`,
            sql`${schema.customerSession.expires_at} > ${deps.now()}`,
          ),
        )
        .orderBy(sql`${schema.customerSession.last_used_at} desc`)
        .limit(100);
      return { items: rows.map(presentSession) };
    }) satisfies OperationHandler<typeof customerSessionsList>,

    sessionsRevoke: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      let revoked: number;
      if (input.session_id !== undefined) {
        const sessionId = decodePublicId('cses', input.session_id);
        if (sessionId === undefined) throw notFound('session_id');
        revoked = await revokeSessions(customer.id, 'staff_revoked', { sessionId });
        if (revoked > 0) {
          await emit(context, 'customer.sessions_revoked', customer.id, {
            customer_id: cus(customer.id),
            reason: 'staff_revoked',
            count: revoked,
          });
        }
      } else {
        revoked = await revokeAllWithEvent(context, customer.id, 'staff_revoked');
      }
      await recordTimeline(environment.id, customer.id, 'sessions_revoked', context, {
        data: { reason: 'staff_revoked', count: revoked },
      });
      await writeAudit(deps.audit, context, {
        operation: 'customer.sessions_revoke',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
        context: { count: revoked, ...(input.session_id ? { session_id: input.session_id } : {}) },
      });
      return { revoked };
    }) satisfies OperationHandler<typeof customerSessionsRevoke>,

    unlock: (async (input, context) => {
      const environment = environmentOf(context);
      const customer = await findCustomer(environment.id, input.id, { lock: true, field: 'id' });
      assertEditable(customer);
      if (customer.login_locked_until === null && customer.failed_login_count === 0) {
        return present(customer);
      }
      const [updated] = await db
        .update(schema.customer)
        .set({ login_locked_until: null, failed_login_count: 0, ...actorColumns(context) })
        .where(eq(schema.customer.id, customer.id))
        .returning();
      if (!updated) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: 'customer.unlock',
        action: 'update',
        resource: { type: 'customer', id: customer.id, display: customer.email },
        before: customer,
        after: updated,
      });
      return present(updated);
    }) satisfies OperationHandler<typeof customerUnlock>,
  };
}
