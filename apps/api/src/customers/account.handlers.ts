import {
  customerError,
  decodePublicId,
  encodePublicId,
  resolveList,
  type customerDeletionConfirm,
  type customerDeletionRequest,
  type customerMe,
  type customerMeUpdate,
  type customerOrdersList,
  type storefrontCustomerAddressCreate,
  type storefrontCustomerAddressDelete,
  type storefrontCustomerAddressList,
  type storefrontCustomerAddressSetDefault,
  type storefrontCustomerAddressUpdate,
  type storefrontCustomerSessionRevoke,
  type storefrontCustomerSessionsList,
} from '@commerce/contracts';
import { verifyShopperPassword } from '@commerce/auth';
import { and, db, eq, schema, sql } from '@commerce/db';
import { emit, environmentOf, notFound, writeAudit } from '../attributes/support.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { loadAccountSettings } from './account-settings.js';
import { addressHandlers } from './address.handlers.js';
import { customerHandlers } from './customer.handlers.js';
import { recordTimeline } from './lookup.js';
import { consumeToken, issueToken } from './one-time-tokens.js';
import type { CustomerDependencies } from './ports.js';
import { adr, cus, presentStorefrontCustomer } from './present.js';
import {
  asCustomer,
  assertRedirect,
  channelOrFail,
  consumeLimits,
  credentialOf,
  customerById,
  mailBuckets,
} from './shopper-accounts.js';
import { presentSession, revokeAllWithEvent, revokeSessions } from './shopper-sessions.js';

// F14 §9.6 storefront account self-service (slice F14.5). Every operation acts on the shopper of
// the X-Customer-Token only: ids from the request are checked against that customer, and an
// address or session of someone else answers NOT_FOUND like an unknown one.

type CustomerRow = schema.CustomerRow;

function shopperOf(context: OperationContext) {
  const shopper = context.customer;
  if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
  return shopper;
}

/** The address (`adr_…`) when it belongs to the customer; NOT_FOUND otherwise. */
async function ownAddress(customerId: string, ref: string, field: string): Promise<string> {
  const id = decodePublicId('adr', ref);
  if (id === undefined) throw notFound(field);
  const [row] = await db
    .select({ id: schema.customerAddress.id })
    .from(schema.customerAddress)
    .where(
      and(eq(schema.customerAddress.id, id), eq(schema.customerAddress.customer_id, customerId)),
    )
    .limit(1);
  if (!row) throw notFound(field);
  return row.id;
}

export function accountHandlers(deps: CustomerDependencies) {
  const customers = customerHandlers(deps);
  const addresses = addressHandlers(deps);

  async function liveCustomer(context: OperationContext): Promise<CustomerRow> {
    const shopper = shopperOf(context);
    const row = await customerById(shopper.customerId, false);
    if (!row || (row.status !== 'active' && row.status !== 'disabled')) {
      throw customerError('CUSTOMER_TOKEN_INVALID');
    }
    return row;
  }

  async function me(context: OperationContext, row: CustomerRow) {
    const shopper = shopperOf(context);
    const groups = await db.execute<{ slug: string; name: string }>(sql`
      select g.slug, g.name from customer_group_member m
        join customer_group g on g.id = m.customer_group_id
       where m.customer_id = ${row.id} and g.status = 'active' and g.is_storefront_visible
         and (m.valid_until is null or m.valid_until > now())
       order by g.name`);
    const login = await db
      .select({ id: schema.customerLogin.id })
      .from(schema.customerLogin)
      .where(eq(schema.customerLogin.customer_id, row.id))
      .limit(1);
    const credential = login[0] ? await credentialOf(login[0].id) : undefined;
    const [session] = await db
      .select({ expires_at: schema.customerSession.expires_at })
      .from(schema.customerSession)
      .where(eq(schema.customerSession.id, shopper.sessionId));
    return {
      ...(await presentStorefrontCustomer(row)),
      groups: groups.rows,
      sign_in_methods: { password: Boolean(credential?.password_hash) },
      impersonation:
        shopper.kind === 'impersonation' && session
          ? { expires_at: session.expires_at.toISOString() }
          : null,
    };
  }

  const actorOf = (context: OperationContext) => asCustomer(context, shopperOf(context).customerId);

  return {
    me: (async (_input, context) =>
      me(context, await liveCustomer(context))) satisfies OperationHandler<typeof customerMe>,

    meUpdate: (async (input, context) => {
      const row = await liveCustomer(context);
      await customers.update({ ...input, id: cus(row.id) }, actorOf(context));
      return me(context, await liveCustomer(context));
    }) satisfies OperationHandler<typeof customerMeUpdate>,

    addressList: (async (_input, context) => {
      const row = await liveCustomer(context);
      const page = await addresses.list(
        { customer_id: cus(row.id), first: 100, include_total: false },
        actorOf(context),
      );
      return { items: page.items };
    }) satisfies OperationHandler<typeof storefrontCustomerAddressList>,

    addressCreate: (async (input, context) => {
      const row = await liveCustomer(context);
      return addresses.create({ ...input, customer_id: cus(row.id) }, actorOf(context));
    }) satisfies OperationHandler<typeof storefrontCustomerAddressCreate>,

    addressUpdate: (async (input, context) => {
      const row = await liveCustomer(context);
      const id = await ownAddress(row.id, input.id, 'id');
      return addresses.update({ ...input, id: adr(id) }, actorOf(context));
    }) satisfies OperationHandler<typeof storefrontCustomerAddressUpdate>,

    addressDelete: (async (input, context) => {
      const row = await liveCustomer(context);
      const id = await ownAddress(row.id, input.id, 'id');
      return addresses.delete({ id: adr(id) }, actorOf(context));
    }) satisfies OperationHandler<typeof storefrontCustomerAddressDelete>,

    addressSetDefault: (async (input, context) => {
      const row = await liveCustomer(context);
      const id = await ownAddress(row.id, input.address_id, 'address_id');
      await addresses.setDefault(
        { customer_id: cus(row.id), address_id: adr(id), type: input.type },
        actorOf(context),
      );
      return me(context, await liveCustomer(context));
    }) satisfies OperationHandler<typeof storefrontCustomerAddressSetDefault>,

    ordersList: (async (input, context) => {
      const row = await liveCustomer(context);
      const list = resolveList(input, { sortable: [] });
      const all = [...(await deps.orders.summariesOf(row.id))].sort(
        (a, b) => b.placedAt.getTime() - a.placedAt.getTime() || b.id.localeCompare(a.id),
      );
      // Offset paging over the F18 port until F18 serves a keyset list of its own.
      const start = list.after ? Number(Buffer.from(list.after, 'base64url').toString()) || 0 : 0;
      const slice = all.slice(start, start + list.first);
      const next = start + slice.length;
      const hasNext = next < all.length;
      return {
        items: slice.map((order) => ({
          id: encodePublicId('ord', order.id),
          currency: order.currency,
          total: order.total,
          refunded: order.refunded,
          placed_at: order.placedAt.toISOString(),
        })),
        page_info: {
          has_next_page: hasNext,
          has_previous_page: start > 0,
          start_cursor: null,
          end_cursor: hasNext ? Buffer.from(String(next)).toString('base64url') : null,
        },
      };
    }) satisfies OperationHandler<typeof customerOrdersList>,

    sessionsList: (async (_input, context) => {
      const shopper = shopperOf(context);
      if (shopper.kind === 'impersonation') throw customerError('IMPERSONATION_FORBIDDEN');
      const rows = await db
        .select()
        .from(schema.customerSession)
        .where(
          and(
            eq(schema.customerSession.customer_id, shopper.customerId),
            sql`${schema.customerSession.revoked_at} is null`,
            sql`${schema.customerSession.expires_at} > ${deps.now()}`,
          ),
        )
        .orderBy(sql`${schema.customerSession.last_used_at} desc`)
        .limit(100);
      return {
        items: rows.map((row) => ({
          ...presentSession(row),
          current: row.id === shopper.sessionId,
        })),
      };
    }) satisfies OperationHandler<typeof storefrontCustomerSessionsList>,

    sessionRevoke: (async (input, context) => {
      const shopper = shopperOf(context);
      if (shopper.kind === 'impersonation') throw customerError('IMPERSONATION_FORBIDDEN');
      const sessionId = decodePublicId('cses', input.session_id);
      if (sessionId === undefined) throw notFound('session_id');
      const revoked = await revokeSessions(shopper.customerId, 'logout', { sessionId });
      if (revoked > 0) {
        await emit(actorOf(context), 'customer.signed_out', shopper.customerId, {
          customer_id: cus(shopper.customerId),
          all_sessions: false,
        });
      }
      return { revoked };
    }) satisfies OperationHandler<typeof storefrontCustomerSessionRevoke>,

    deletionRequest: (async (input, context) => {
      const shopper = shopperOf(context);
      // BR-F14-32: staff viewing the account cannot delete it.
      if (shopper.kind === 'impersonation') throw customerError('IMPERSONATION_FORBIDDEN');
      const row = await liveCustomer(context);
      const settings = await loadAccountSettings(environmentOf(context).id);
      const channel = await channelOrFail(deps, input.channel, 'channel');
      assertRedirect(input.redirect_url, settings);
      const credential = await credentialOf(shopper.loginId);
      if (!credential?.password_hash) throw customerError('NO_PASSWORD_LOGIN');
      if (!(await verifyShopperPassword(credential.password_hash, input.password))) {
        throw customerError('INVALID_CREDENTIALS', 'password');
      }
      await consumeLimits(deps, context, mailBuckets(context.request.ip, row.email));
      const actor = actorOf(context);
      const token = await issueToken({
        kind: 'account_deletion',
        customerId: row.id,
        target: row.email,
        redirectUrl: input.redirect_url ?? null,
        channelId: channel.id,
        ip: context.request.ip,
        now: deps.now(),
      });
      let confirmUrl: string | null = null;
      const base =
        input.redirect_url ??
        (channel.baseUrl
          ? `${channel.baseUrl.replace(/\/$/, '')}${settings.account_deletion_path}`
          : null);
      if (base) {
        const url = new URL(base);
        url.searchParams.set('token', token);
        confirmUrl = url.toString();
      }
      await recordTimeline(environmentOf(context).id, row.id, 'account_deletion_requested', actor);
      await emit(actor, 'customer.deletion_requested', row.id, {
        customer_id: cus(row.id),
        token,
        confirm_url: confirmUrl,
      });
      return { accepted: true as const };
    }) satisfies OperationHandler<typeof customerDeletionRequest>,

    deletionConfirm: (async (input, context) => {
      const token = await consumeToken(input.token, ['account_deletion'], deps.now());
      const row = token.customer_id ? await customerById(token.customer_id) : undefined;
      if (
        !row ||
        row.status !== 'active' ||
        row.email.toLowerCase() !== token.target.toLowerCase()
      ) {
        throw customerError('INVALID_TOKEN', 'token');
      }
      const environment = environmentOf(context);
      const settings = await loadAccountSettings(environment.id);
      const now = deps.now();
      const scheduled = new Date(now.getTime() + settings.account_deletion_grace_days * 86_400_000);
      const actor = asCustomer(context, row.id);
      const [updated] = await db
        .update(schema.customer)
        .set({
          status: 'deleted',
          deleted_at: now,
          erasure_scheduled_for: scheduled,
          version: sql`${schema.customer.version} + 1`,
          updated_by_type: 'customer',
          updated_by_id: row.id,
        })
        .where(eq(schema.customer.id, row.id))
        .returning();
      if (!updated) throw customerError('INVALID_TOKEN', 'token');
      await revokeAllWithEvent(actor, row.id, 'deleted');
      await recordTimeline(environment.id, row.id, 'account_deleted', actor, {
        data: { erasure_scheduled_for: scheduled.toISOString(), source: 'customer' },
      });
      await writeAudit(deps.audit, actor, {
        operation: 'customer.deletion_confirm',
        action: 'delete',
        resource: { type: 'customer', id: row.id, display: row.email },
        before: row,
        after: updated,
        context: { grace_days: settings.account_deletion_grace_days },
      });
      await emit(actor, 'customer.deleted', row.id, {
        id: cus(row.id),
        email: row.email,
        erasure_scheduled_for: scheduled.toISOString(),
      });
      return { deleted: true as const, erasure_scheduled_for: scheduled.toISOString() };
    }) satisfies OperationHandler<typeof customerDeletionConfirm>,
  };
}
