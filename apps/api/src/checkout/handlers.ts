import {
  ApiError,
  assertExpectedVersion,
  DISCOUNT_ERRORS,
  checkoutError,
  customerError,
  discountError,
  type DiscountErrorCode,
  type checkoutAcknowledgePriceChanges,
  type checkoutDeliveryClear,
  type checkoutDiscountHints,
  type checkoutDeliveryOptions,
  type checkoutSetDelivery,
  type checkoutPromoCodeAdd,
  type checkoutPromoCodeRemove,
  type checkoutStoreCreditSet,
  type checkoutLoyaltyPointsApply,
  type checkoutLoyaltyPointsRemove,
  type checkoutLoyaltyRewardApply,
  type checkoutLoyaltyRewardRemove,
  type checkoutLoyaltyQuote,
  loyaltyError,
  type checkoutGiftCardAdd,
  type checkoutGiftCardRemove,
  type checkoutGiftDecline,
  type checkoutGiftRestore,
  type checkoutGiftOptions,
  type checkoutGiftSelect,
  decodePublicId,
  encodePublicId,
  type CheckoutAddressInput,
  type checkoutAddressFromAccount,
  type checkoutBillingAddressUpdate,
  type checkoutCustomerAttach,
  type checkoutCustomerDetach,
  type checkoutShippingAddressUpdate,
  type checkoutEmailUpdate,
  type checkoutGet,
  type checkoutMetadataUpdate,
  type checkoutRecalculate,
  type checkoutLinesAdd,
  type checkoutLinesDelete,
  type checkoutLinesUpdate,
  type checkoutDetailsUpdate,
  type checkoutRecover,
  type checkoutTouch,
  type storefrontCheckoutCreate,
  type storefrontCheckoutGet,
  type storefrontCheckoutMetadataUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, schema, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { normalizeEmail } from '../customers/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
import {
  addressProblems,
  deliveryPhone,
  inputOfAccountAddress,
  validateAddress,
  type CheckoutAddress,
} from './addresses.js';
import { attachCustomer, detachPatch, type MergeResult } from './customer.js';
import { completionHandler } from './complete.js';
import { clearDelivery, deliveryFactsOf, loadDelivery, storeDelivery } from './delivery.js';
import {
  addLines,
  deleteLines,
  hasLineChanges,
  noLineChanges,
  updateLines,
  type LineContext,
  type LinesChanged,
} from './lines.js';
import type { CheckoutDependencies } from './ports.js';
import { verifyRecoveryToken, type RecoverySource } from './recovery.js';
import { normalizeCode } from '../discounts/codes.js';
import { formatDecimal, roundCurrency } from '../taxes/engine/money.js';
import {
  currencyDecimals,
  discountsOf,
  giftCardsOf,
  linesOf,
  loyaltyDiscountable,
  pricingContextOf,
  recalculate,
  type PipelineDeps,
} from './pricing/pipeline.js';
import { unitsOf, type DiscountLine } from './pricing/steps.js';
import { presentAdminCheckout, presentCheckout } from './present.js';
import { loadCheckoutSettings, type CheckoutSettings } from './settings.js';
import {
  actorColumns,
  assertMutable,
  assertStorefrontMetadata,
  emitCheckoutEvent,
  expiresAt,
  loadAdminCheckout,
  loadStorefrontCheckout,
  keyAllowsChannel,
  notFound,
  reactivation,
  selectCheckout,
  type CheckoutRow,
  type LineRow,
} from './store.js';

/** `a***@example.com`: enough for the shopper to recognise the account. */
function maskEmail(email: string | null): string | null {
  if (email === null) return null;
  const at = email.indexOf('@');
  if (at < 1) return null;
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

// F15 §9.2 Storefront operations of F15.1 (create, get, touch, lines, email, metadata), F15.3
// (addresses, customer attach/detach with the §8.10 cart merge) and the Admin `checkout.get`. Every mutation locks the checkout row, checks it is mutable, applies its
// change, touches activity (§8.12), bumps `version`, recalculates (§8.1) and emits
// `checkout.updated` with the lines that changed.

type Metadata = Record<string, unknown>;

/** A `metadata` patch: a null value removes the key (§9.2 `metadata_update`). */
export function patchMetadata(current: Metadata, patch: Metadata): Metadata {
  const removed = new Set(
    Object.entries(patch)
      .filter(([, value]) => value === null)
      .map(([key]) => key),
  );
  return Object.fromEntries(
    Object.entries({ ...current, ...patch }).filter(([key]) => !removed.has(key)),
  );
}

const TOUCH_INTERVAL_MS = 60_000;

type MutationResult = {
  patch?: Partial<typeof schema.checkout.$inferInsert>;
  changes?: Record<string, [unknown, unknown]>;
  /** No `checkout.updated` (the operation emits its own event). */
  silent?: boolean;
  /** Recalculate even when the price hash is unchanged (an input outside the hash changed). */
  force?: boolean;
};

/** The pricing pipeline of the checkout module's dependencies. */
export function pipelineOf(deps: CheckoutDependencies): PipelineDeps {
  return {
    catalog: deps.catalog,
    steps: deps.steps,
    now: deps.now,
    checkoutProblems: addressProblems(deps.customers),
    stock: deps.stock,
  };
}

export function checkoutHandlers(deps: CheckoutDependencies) {
  const pipeline = pipelineOf(deps);

  const lineContext = (
    context: OperationContext,
    checkout: CheckoutRow,
    settings: CheckoutSettings,
  ): LineContext => ({
    context,
    checkout,
    settings,
    catalog: deps.catalog,
    bundles: deps.bundles,
    now: deps.now(),
  });

  /** Admin representation for event payloads. */
  async function eventCheckout(row: CheckoutRow, lines: readonly LineRow[]) {
    return presentAdminCheckout(row, lines);
  }

  async function emitUpdated(
    context: OperationContext,
    row: CheckoutRow,
    lines: readonly LineRow[],
    changed: LinesChanged,
    changes?: Record<string, [unknown, unknown]>,
  ) {
    await emitCheckoutEvent(
      context,
      'checkout.updated',
      row,
      {
        checkout: await eventCheckout(row, lines),
        channel_id: encodePublicId('chn', row.channel_id),
        lines_changed: {
          added: changed.added.map((id) => encodePublicId('chl', id)),
          removed: changed.removed.map((id) => encodePublicId('chl', id)),
          quantity_changed: changed.quantity_changed.map((id) => encodePublicId('chl', id)),
        },
      },
      changes,
    );
  }

  /** §8.12 touch: activity, expiry by the checkout's facts; with the version bump of a mutation. */
  async function touchAndBump(
    context: OperationContext,
    row: CheckoutRow,
    settings: CheckoutSettings,
    patch: Partial<typeof schema.checkout.$inferInsert> = {},
  ): Promise<CheckoutRow> {
    const now = deps.now();
    const [{ count } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.checkoutLine)
      .where(eq(schema.checkoutLine.checkout_id, row.id));
    const customerId = patch.customer_id === undefined ? row.customer_id : patch.customer_id;
    const email = patch.email === undefined ? row.email : patch.email;
    const [updated] = await db
      .update(schema.checkout)
      .set({
        ...patch,
        ...(await reactivation(context, row, now)),
        last_activity_at: now,
        expires_at: expiresAt({ lineCount: count, customerId, email }, settings, now),
        version: sql`${schema.checkout.version} + 1`,
        ...actorColumns(context, 'updated'),
      })
      .where(eq(schema.checkout.id, row.id))
      .returning();
    return updated ?? row;
  }

  /**
   * The common path of a Storefront mutation. `apply` changes lines or returns the checkout
   * columns to set; it reports the scalar changes for `checkout.updated`.
   */
  async function mutate(
    context: OperationContext,
    input: { id: string; expected_version?: number | undefined },
    apply: (state: {
      row: CheckoutRow;
      lines: LineRow[];
      settings: CheckoutSettings;
      changed: LinesChanged;
    }) => Promise<MutationResult>,
  ) {
    const row = await loadStorefrontCheckout(context, input.id, { lock: true });
    await assertMutable(row, input.expected_version);
    const settings = await loadCheckoutSettings(row.channel_id);
    const lines = await linesOf(row.id);
    const changed = noLineChanges();
    const result = await apply({ row, lines, settings, changed });
    const touched = await touchAndBump(context, row, settings, result.patch);
    const priced = await recalculate(pipeline, touched, { force: result.force === true });
    const changes = result.changes ?? {};
    if (
      result.silent !== true &&
      (hasLineChanges(changed) || Object.keys(changes).length > 0 || priced.changed)
    ) {
      await emitUpdated(context, priced.row, priced.lines, changed, changes);
    }
    context.cache?.private();
    return priced;
  }

  // -------------------------------------------------------------------------------------------

  /** §8.12: the expiry of a checkout from its stored facts (after lines or customer changed). */
  async function refreshExpiry(row: CheckoutRow, settings: CheckoutSettings): Promise<CheckoutRow> {
    const [{ count } = { count: 0 }] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(schema.checkoutLine)
      .where(eq(schema.checkoutLine.checkout_id, row.id));
    const [updated] = await db
      .update(schema.checkout)
      .set({
        expires_at: expiresAt(
          { lineCount: count, customerId: row.customer_id, email: row.email },
          settings,
          deps.now(),
        ),
      })
      .where(eq(schema.checkout.id, row.id))
      .returning();
    return updated ?? row;
  }

  /** BR-F15-14: the billing snapshot mirrors shipping (phone and VAT id included). */
  const mirror = (address: CheckoutAddress): CheckoutAddress => ({ ...address });

  async function emitCustomerAttached(
    context: OperationContext,
    row: CheckoutRow,
    merge: MergeResult,
  ) {
    await emitCheckoutEvent(context, 'checkout.customer_attached', row, {
      checkout_id: encodePublicId('chk', row.id),
      customer_id: encodePublicId('cus', row.customer_id as string),
      channel_id: encodePublicId('chn', row.channel_id),
      merged_checkout_id:
        merge.mergedCheckoutId === null ? null : encodePublicId('chk', merge.mergedCheckoutId),
      lines_merged: merge.linesMerged,
      lines_skipped: merge.linesSkipped,
    });
  }

  const presentMerge = (merge: MergeResult) => ({
    merged_checkout_id:
      merge.mergedCheckoutId === null ? null : encodePublicId('chk', merge.mergedCheckoutId),
    lines_merged: merge.linesMerged,
    lines_skipped: merge.linesSkipped,
  });

  const create: OperationHandler<typeof storefrontCheckoutCreate> = async (input, context) => {
    environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    if (input.metadata) assertStorefrontMetadata(input.metadata, 'metadata');
    const email = input.email === undefined ? null : normalizeEmail(input.email);
    const settings = await loadCheckoutSettings(channel.id);
    const shipping = input.shipping_address
      ? await validateAddress(input.shipping_address, settings, { field: 'shipping_address' })
      : null;
    const sameAsShipping = input.billing_same_as_shipping === true;
    const billing =
      sameAsShipping && shipping
        ? mirror(shipping)
        : input.billing_address
          ? await validateAddress(input.billing_address, settings, { field: 'billing_address' })
          : null;
    const now = deps.now();
    const [inserted] = await db
      .insert(schema.checkout)
      .values({
        channel_id: channel.id,
        currency: channel.currency,
        origin: 'storefront',
        email,
        email_captured_at: email === null ? null : now,
        locale: channel.locale,
        customer_note: input.customer_note ?? null,
        shipping_address: shipping,
        billing_address: billing,
        billing_same_as_shipping: sameAsShipping,
        metadata: input.metadata ?? {},
        attribution: input.attribution ?? {},
        visitor_id: input.visitor_id ?? null,
        last_activity_at: now,
        expires_at: expiresAt({ lineCount: 0, customerId: null, email }, settings, now),
        ...actorColumns(context, 'created'),
        ...actorColumns(context, 'updated'),
      })
      .returning();
    let row = inserted as CheckoutRow;
    if (input.lines && input.lines.length > 0) {
      // The signed-in shopper counts already here: their tier may open a product early (BR-F20-47).
      const buyer = { ...row, customer_id: context.customer?.customerId ?? null };
      await addLines(lineContext(context, buyer, settings), [], input.lines, noLineChanges());
    }
    // §9.2: with a customer token the checkout is attached at once (and the §8.10 merge runs).
    let attached: { merge: MergeResult; emailCaptured: boolean } | null = null;
    if (context.customer) {
      const outcome = await attachCustomer(
        context,
        row,
        context.customer.customerId,
        settings,
        { customers: deps.customers, catalog: deps.catalog, stock: deps.stock, now },
        noLineChanges(),
      );
      const [updated] = await db
        .update(schema.checkout)
        .set(outcome.patch)
        .where(eq(schema.checkout.id, row.id))
        .returning();
      row = updated ?? row;
      attached = { merge: outcome.merge, emailCaptured: outcome.emailCaptured };
    }
    row = await refreshExpiry(row, settings);
    const priced = await recalculate(pipeline, row, { force: true });
    await emitCheckoutEvent(context, 'checkout.created', priced.row, {
      checkout: await eventCheckout(priced.row, priced.lines),
      channel_id: encodePublicId('chn', priced.row.channel_id),
    });
    if (email !== null || attached?.emailCaptured === true) {
      await emitEmailCaptured(context, priced.row);
    }
    if (attached) await emitCustomerAttached(context, priced.row, attached.merge);
    context.cache?.private();
    return presentCheckout(priced.row, priced.lines);
  };

  async function emitEmailCaptured(context: OperationContext, row: CheckoutRow) {
    await emitCheckoutEvent(context, 'checkout.email_captured', row, {
      checkout_id: encodePublicId('chk', row.id),
      email: row.email,
      customer_id: row.customer_id === null ? null : encodePublicId('cus', row.customer_id),
      channel_id: encodePublicId('chn', row.channel_id),
      line_count: row.line_count,
      total_gross: (await presentCheckout(row, [])).totals.total.gross,
      currency: row.currency,
    });
  }

  /**
   * BR-F15-20 lazy recalculation on read: when the stored prices expired, the reader that gets the
   * row lock recalculates; concurrent readers get the stored values with `prices_stale: true`.
   */
  const get: OperationHandler<typeof storefrontCheckoutGet> = async (input, context) => {
    const row = await loadStorefrontCheckout(context, input.id);
    context.cache?.private();
    const now = deps.now();
    const expired =
      row.status === 'active' && (row.prices_expire_at === null || row.prices_expire_at <= now);
    if (!expired) return presentCheckout(row, await linesOf(row.id));
    const [locked] = await db
      .select()
      .from(schema.checkout)
      .where(eq(schema.checkout.id, row.id))
      .for('update', { skipLocked: true })
      .limit(1);
    if (!locked) return presentCheckout(row, await linesOf(row.id), { stale: true });
    const priced = await recalculate(pipeline, locked);
    if (priced.changed) await emitUpdated(context, priced.row, priced.lines, noLineChanges());
    return presentCheckout(priced.row, priced.lines);
  };

  /** §8.12: keeps the cart alive; at most one write a minute. */
  const touch: OperationHandler<typeof checkoutTouch> = async (input, context) => {
    const row = await loadStorefrontCheckout(context, input.id, { lock: true });
    if (row.status !== 'active') throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');
    context.cache?.private();
    const now = deps.now();
    if (now.getTime() - row.last_activity_at.getTime() < TOUCH_INTERVAL_MS) {
      return { last_activity_at: row.last_activity_at.toISOString(), reservation_expires_at: null };
    }
    const settings = await loadCheckoutSettings(row.channel_id);
    const [updated] = await db
      .update(schema.checkout)
      .set({
        ...(await reactivation(context, row, now)),
        last_activity_at: now,
        expires_at: expiresAt(
          { lineCount: row.line_count, customerId: row.customer_id, email: row.email },
          settings,
          now,
        ),
      })
      .where(eq(schema.checkout.id, row.id))
      .returning({ last_activity_at: schema.checkout.last_activity_at });
    // §8.5: a touch keeps the F10 reservations alive.
    const reservedUntil = await deps.stock.refresh(row.id);
    return {
      last_activity_at: (updated?.last_activity_at ?? now).toISOString(),
      reservation_expires_at: reservedUntil?.toISOString() ?? null,
    };
  };

  const linesAdd: OperationHandler<typeof checkoutLinesAdd> = async (input, context) => {
    let results: Awaited<ReturnType<typeof addLines>> = [];
    const priced = await mutate(context, input, async ({ row, lines, settings, changed }) => {
      results = await addLines(lineContext(context, row, settings), lines, input.lines, changed);
      return {};
    });
    return {
      ...(await presentCheckout(priced.row, priced.lines)),
      line_results: results.map((r) => ({ ...r, line_id: encodePublicId('chl', r.line_id) })),
    };
  };

  const linesUpdate: OperationHandler<typeof checkoutLinesUpdate> = async (input, context) => {
    const priced = await mutate(context, input, async ({ row, lines, settings, changed }) => {
      await updateLines(lineContext(context, row, settings), lines, input.lines, changed);
      return {};
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const linesDelete: OperationHandler<typeof checkoutLinesDelete> = async (input, context) => {
    const priced = await mutate(context, input, async ({ row, lines, settings, changed }) => {
      await deleteLines(lineContext(context, row, settings), lines, input.line_ids, changed);
      return {};
    });
    return presentCheckout(priced.row, priced.lines);
  };

  /**
   * BR-F15-26: the shopper saw the new prices. The lines' prior price is cleared and the forced
   * recalculation sets it to the current catalogue unit price, which clears `PRICE_CHANGED`.
   */
  const acknowledgePriceChanges: OperationHandler<typeof checkoutAcknowledgePriceChanges> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, async ({ lines }) => {
      const ids =
        input.line_ids === undefined
          ? lines.map((line) => line.id)
          : input.line_ids.map((ref, index) => {
              const id = decodePublicId('chl', ref);
              const line = id === undefined ? undefined : lines.find((l) => l.id === id);
              if (!line) throw checkoutError('LINE_NOT_FOUND', `line_ids.${String(index)}`);
              return line.id;
            });
      if (ids.length > 0) {
        await db
          .update(schema.checkoutLine)
          .set({ prior_unit_price_amount: null })
          .where(inArray(schema.checkoutLine.id, ids));
      }
      return { force: true };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const emailUpdate: OperationHandler<typeof checkoutEmailUpdate> = async (input, context) => {
    const state = { captured: false };
    const priced = await mutate(context, input, ({ row, settings }) => {
      const email = normalizeEmail(input.email);
      if (row.customer_id !== null && settings.use_account_email && email !== row.email) {
        throw checkoutError('CHECKOUT_OWNED_BY_CUSTOMER', 'email');
      }
      if (email === row.email) return Promise.resolve({});
      state.captured = row.email_captured_at === null;
      return Promise.resolve({
        patch: { email, ...(state.captured ? { email_captured_at: deps.now() } : {}) },
        changes: { email: [row.email, email] },
      });
    });
    if (state.captured) await emitEmailCaptured(context, priced.row);
    // 03 C-28: a ticked box is email consent with its proof; an unticked one changes nothing.
    const { email, customer_id, channel_id } = priced.row;
    if (input.accepts_marketing === true && email !== null) {
      await deps.marketingOptIn.capture(context, {
        customer: customer_id === null ? { email } : { id: customer_id },
        source: 'checkout',
        consentText: input.marketing_consent_text ?? null,
        channelId: channel_id,
      });
    }
    return withPendingCode(context, priced.row, await presentCheckout(priced.row, priced.lines));
  };

  /** §9.2 `checkout.details_update` (F15.12): note, purchase order number, gift message. */
  const detailsUpdate: OperationHandler<typeof checkoutDetailsUpdate> = async (input, context) => {
    const priced = await mutate(context, input, ({ row, settings }) => {
      const patch: Partial<typeof schema.checkout.$inferInsert> = {};
      const changes: Record<string, [unknown, unknown]> = {};
      const text = (value: string | null) => {
        const trimmed = value?.trim() ?? '';
        return trimmed === '' ? null : trimmed;
      };
      if (input.customer_note !== undefined) {
        const note = text(input.customer_note);
        if (note !== row.customer_note) {
          patch.customer_note = note;
          changes['customer_note'] = [row.customer_note, note];
        }
      }
      if (input.purchase_order_number !== undefined) {
        const po = text(input.purchase_order_number);
        if (po !== null && (settings.po_number_mode === 'hidden' || po.length > 64)) {
          throw checkoutError('PO_NUMBER_INVALID', 'purchase_order_number');
        }
        if (po !== row.purchase_order_number) {
          patch.purchase_order_number = po;
          changes['purchase_order_number'] = [row.purchase_order_number, po];
        }
      }
      if (input.gift_message !== undefined) {
        const message = text(input.gift_message);
        if (message !== null && !settings.gift_message_enabled) {
          throw checkoutError('GIFT_MESSAGE_DISABLED', 'gift_message');
        }
        if (message !== null && message.length > settings.gift_message_max_length) {
          throw checkoutError('TOO_LONG', 'gift_message', {
            max_length: settings.gift_message_max_length,
          });
        }
        if (message !== row.gift_message) {
          patch.gift_message = message;
          changes['gift_message'] = [row.gift_message, message];
        }
      }
      if (input.accept_terms === true) {
        patch.terms_accepted_at = deps.now();
        patch.terms_version = settings.terms_version;
        changes['terms_version'] = [row.terms_version, settings.terms_version];
      }
      return Promise.resolve({ patch, changes });
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const metadataUpdate: OperationHandler<typeof storefrontCheckoutMetadataUpdate> = async (
    input,
    context,
  ) => {
    const state: { lineId: string | null; metadata: Metadata } = { lineId: null, metadata: {} };
    const priced = await mutate(context, input, async ({ row, lines }) => {
      if (input.line_id !== undefined) {
        const line = lines.find((l) => encodePublicId('chl', l.id) === input.line_id);
        if (!line) throw checkoutError('LINE_NOT_FOUND', 'line_id');
        state.metadata = patchMetadata(line.metadata, input.metadata);
        assertStorefrontMetadata(state.metadata, 'metadata');
        state.lineId = line.id;
        await db
          .update(schema.checkoutLine)
          .set({
            metadata: state.metadata,
            ...actorColumns(context, 'updated'),
            version: sql`${schema.checkoutLine.version} + 1`,
          })
          .where(eq(schema.checkoutLine.id, line.id));
        return { silent: true };
      }
      state.metadata = patchMetadata(row.metadata, input.metadata);
      assertStorefrontMetadata(state.metadata, 'metadata');
      return { patch: { metadata: state.metadata }, silent: true };
    });
    await emitCheckoutEvent(context, 'checkout.metadata_updated', priced.row, {
      checkout_id: encodePublicId('chk', priced.row.id),
      channel_id: encodePublicId('chn', priced.row.channel_id),
      line_id: state.lineId === null ? null : encodePublicId('chl', state.lineId),
      metadata: state.metadata,
    });
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Addresses (§9.2, BR-F15-13/14) ------------------------------------------------------

  const shippingAddressUpdate: OperationHandler<typeof checkoutShippingAddressUpdate> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, async ({ row, settings }) =>
      shippingPatch(row, settings, input.address, {
        requested: input.validation,
        sameAsBilling: input.billing_same_as_shipping,
        save: input.save_to_account,
        field: 'address',
      }),
    );
    return presentCheckout(priced.row, priced.lines);
  };

  async function shippingPatch(
    row: CheckoutRow,
    settings: CheckoutSettings,
    input: CheckoutAddressInput,
    options: {
      requested?: 'strict' | 'lenient' | undefined;
      sameAsBilling?: boolean | undefined;
      save?: boolean | undefined;
      field: string;
    },
  ): Promise<MutationResult> {
    const address = await validateAddress(input, settings, {
      requested: options.requested,
      field: options.field,
    });
    const same = options.sameAsBilling ?? row.billing_same_as_shipping;
    return {
      patch: {
        shipping_address: address,
        billing_same_as_shipping: same,
        ...(same ? { billing_address: mirror(address) } : {}),
        ...(options.save === undefined ? {} : { save_shipping_address: options.save }),
      },
      changes: {
        shipping_address: [row.shipping_address, address],
        ...(same ? { billing_address: [row.billing_address, address] } : {}),
      },
    };
  }

  async function billingPatch(
    row: CheckoutRow,
    settings: CheckoutSettings,
    input: CheckoutAddressInput,
    options: {
      requested?: 'strict' | 'lenient' | undefined;
      save?: boolean | undefined;
      field: string;
    },
  ): Promise<MutationResult> {
    const address = await validateAddress(input, settings, {
      requested: options.requested,
      field: options.field,
    });
    return {
      patch: {
        billing_address: address,
        billing_same_as_shipping: false,
        ...(options.save === undefined ? {} : { save_billing_address: options.save }),
      },
      changes: { billing_address: [row.billing_address, address] },
    };
  }

  const billingAddressUpdate: OperationHandler<typeof checkoutBillingAddressUpdate> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, async ({ row, settings }) =>
      billingPatch(row, settings, input.address, {
        requested: input.validation,
        save: input.save_to_account,
        field: 'address',
      }),
    );
    return presentCheckout(priced.row, priced.lines);
  };

  /** §9.2 `checkout.address_from_account`: an address of the attached shopper's book. */
  const addressFromAccount: OperationHandler<typeof checkoutAddressFromAccount> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
    const priced = await mutate(context, input, async ({ row, settings }) => {
      const addressId = decodePublicId('adr', input.address_id);
      const address =
        addressId === undefined || row.customer_id !== shopper.customerId
          ? null
          : await deps.customers.address(shopper.customerId, addressId);
      if (!address) throw notFound('address_id');
      const fields = inputOfAccountAddress(address);
      return input.type === 'shipping'
        ? shippingPatch(row, settings, fields, { field: 'address_id' })
        : billingPatch(row, settings, fields, { field: 'address_id' });
    });
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Customer (§8.10, BR-F15-11) ----------------------------------------------------------

  const customerAttach: OperationHandler<typeof checkoutCustomerAttach> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw customerError('CUSTOMER_TOKEN_INVALID');
    const state: { merge: MergeResult; emailCaptured: boolean; attached: boolean } = {
      merge: { mergedCheckoutId: null, linesMerged: 0, linesSkipped: 0 },
      emailCaptured: false,
      attached: false,
    };
    const priced = await mutate(context, input, async ({ row, settings, changed }) => {
      const outcome = await attachCustomer(
        context,
        row,
        shopper.customerId,
        settings,
        { customers: deps.customers, catalog: deps.catalog, stock: deps.stock, now: deps.now() },
        changed,
      );
      state.merge = outcome.merge;
      state.emailCaptured = outcome.emailCaptured;
      state.attached = row.customer_id === null;
      return { patch: outcome.patch, changes: outcome.changes };
    });
    if (state.emailCaptured) await emitEmailCaptured(context, priced.row);
    if (state.attached) await emitCustomerAttached(context, priced.row, state.merge);
    return {
      ...(await withPendingCode(
        context,
        priced.row,
        await presentCheckout(priced.row, priced.lines),
      )),
      merge_result: presentMerge(state.merge),
    };
  };

  const customerDetach: OperationHandler<typeof checkoutCustomerDetach> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, ({ row }) => Promise.resolve(detachPatch(row)));
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Promo codes and store credit (§8.7, BR-F15-35, BR-F15-37) ----------------------------

  /** The lines F13 prices, from the stored line prices. */
  const discountLinesOf = (lines: readonly LineRow[]): DiscountLine[] =>
    lines.flatMap((line) =>
      line.variant_id === null || line.is_gift || line.line_kind === 'bundle_component'
        ? []
        : [
            {
              lineId: line.id,
              variantId: line.variant_id,
              productId: line.product_id,
              quantity: line.quantity,
              baseUnit: unitsOf(line.base_unit_price_amount),
              hasOverride: line.price_override_amount !== null,
              isGift: false,
            },
          ],
    );

  const rejectCode = (code: string | null, params: Record<string, string>) =>
    discountError(
      code !== null && code in DISCOUNT_ERRORS ? (code as DiscountErrorCode) : 'VOUCHER_NOT_FOUND',
      'code',
      params,
    );

  const promoCodeAdd: OperationHandler<typeof checkoutPromoCodeAdd> = async (input, context) => {
    const priced = await mutate(context, input, async ({ row, lines, settings }) => {
      if (row.promo_codes.length >= settings.max_promo_codes) {
        throw discountError('VOUCHER_MAX_CODES_REACHED', 'code', {
          max: String(settings.max_promo_codes),
        });
      }
      const now = deps.now();
      const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), now);
      const result = await deps.discounts.validateCode(
        context,
        ctx,
        discountLinesOf(lines),
        input.code,
      );
      // §8.7 legacy single box: a gift card code typed as a promo code is attached as a card.
      if (result.outcome === 'gift_card') {
        return attachGiftCard(context, row, settings, input.code, undefined);
      }
      if (result.outcome === 'rejected') throw rejectCode(result.error_code, result.params);
      const promoCodes = [
        ...row.promo_codes,
        {
          code: result.code,
          voucher_code_id:
            result.voucher_code_id === null
              ? null
              : (decodePublicId('vcc', result.voucher_code_id) ?? null),
          voucher_id:
            result.voucher_id === null ? null : (decodePublicId('vch', result.voucher_id) ?? null),
          status: result.outcome,
          error_code: result.error_code,
          hint_id: null,
          attached_at: now.toISOString(),
          discount_amount: '0',
        },
      ];
      return {
        patch: { promo_codes: promoCodes },
        changes: {
          promo_codes: [row.promo_codes.map((c) => c.code), promoCodes.map((c) => c.code)],
        },
      };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const promoCodeRemove: OperationHandler<typeof checkoutPromoCodeRemove> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, async ({ row }) => {
      const wanted = normalizeCode(input.code);
      const found = row.promo_codes.find((c) => c.code === wanted);
      if (!found) throw notFound('code');
      const promoCodes = row.promo_codes.filter((c) => c !== found);
      if (found.voucher_code_id !== null) {
        await deps.discounts.releaseCodes(row.id, [found.voucher_code_id]);
      }
      return {
        patch: { promo_codes: promoCodes },
        changes: {
          promo_codes: [row.promo_codes.map((c) => c.code), promoCodes.map((c) => c.code)],
        },
      };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  /** §8.7 `gift_card_add`: F13 lookup (uniform GIFT_CARD_INVALID), then the next tender slot. */
  async function attachGiftCard(
    context: OperationContext,
    row: CheckoutRow,
    settings: CheckoutSettings,
    code: string,
    pin: string | undefined,
  ): Promise<MutationResult> {
    const attached = await giftCardsOf(row.id);
    const now = deps.now();
    const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), now);
    const card = await deps.discounts.findGiftCard(context, ctx, code, pin);
    if (attached.some((entry) => entry.gift_card_id === card.giftCardId)) return { silent: true };
    if (attached.length >= settings.max_gift_cards) {
      throw checkoutError('MAX_GIFT_CARDS_REACHED', 'code', { max: settings.max_gift_cards });
    }
    await db.insert(schema.checkoutGiftCard).values({
      checkout_id: row.id,
      gift_card_id: card.giftCardId,
      sort: attached.reduce((max, entry) => Math.max(max, entry.sort + 1), 0),
      last4: card.last4,
      attached_at: now,
    });
    return {
      changes: {
        gift_cards: [
          attached.map((entry) => entry.last4),
          [...attached.map((entry) => entry.last4), card.last4],
        ],
      },
    };
  }

  const giftCardAdd: OperationHandler<typeof checkoutGiftCardAdd> = async (input, context) => {
    const priced = await mutate(context, input, ({ row, settings }) =>
      attachGiftCard(context, row, settings, input.code, input.pin),
    );
    return presentCheckout(priced.row, priced.lines);
  };

  const giftCardRemove: OperationHandler<typeof checkoutGiftCardRemove> = async (
    input,
    context,
  ) => {
    const priced = await mutate(context, input, async ({ row }) => {
      const attached = await giftCardsOf(row.id);
      const found = attached.find((entry) => entry.last4 === input.last4.toUpperCase());
      if (!found) throw notFound('last4');
      await db
        .delete(schema.checkoutGiftCard)
        .where(
          and(
            eq(schema.checkoutGiftCard.checkout_id, row.id),
            eq(schema.checkoutGiftCard.gift_card_id, found.gift_card_id),
          ),
        );
      return {
        changes: {
          gift_cards: [
            attached.map((entry) => entry.last4),
            attached.filter((entry) => entry !== found).map((entry) => entry.last4),
          ],
        },
      };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Gift lines (BR-F15-05) -------------------------------------------------------------

  const ruleOf = (ref: string): string => {
    const ruleId = decodePublicId('prr', ref);
    if (ruleId === undefined) throw notFound('promotion_rule_id');
    return ruleId;
  };

  const giftDecline: OperationHandler<typeof checkoutGiftDecline> = async (input, context) => {
    const ruleId = ruleOf(input.promotion_rule_id);
    const priced = await mutate(context, input, ({ row }) => {
      const declined = row.declined_gift_rule_ids;
      if (declined.includes(ruleId)) return Promise.resolve({ silent: true });
      return Promise.resolve({
        patch: { declined_gift_rule_ids: [...declined, ruleId] },
        changes: { declined_gift_rule_ids: [declined.length, declined.length + 1] },
      });
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const giftRestore: OperationHandler<typeof checkoutGiftRestore> = async (input, context) => {
    const ruleId = ruleOf(input.promotion_rule_id);
    const priced = await mutate(context, input, ({ row }) => {
      const declined = row.declined_gift_rule_ids;
      if (!declined.includes(ruleId)) return Promise.resolve({ silent: true });
      return Promise.resolve({
        patch: { declined_gift_rule_ids: declined.filter((id) => id !== ruleId) },
        changes: { declined_gift_rule_ids: [declined.length, declined.length - 1] },
      });
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const giftSelect: OperationHandler<typeof checkoutGiftSelect> = async (input, context) => {
    const ruleId = decodePublicId('prr', input.promotion_rule_id);
    const variantId = decodePublicId('var', input.variant_id);
    if (ruleId === undefined || variantId === undefined) {
      throw checkoutError('GIFT_NOT_SELECTABLE', 'variant_id');
    }
    const priced = await mutate(context, input, ({ row }) => {
      const selected = row.selected_gift_variants;
      return Promise.resolve({
        patch: {
          selected_gift_variants: { ...selected, [ruleId]: variantId },
          declined_gift_rule_ids: row.declined_gift_rule_ids.filter((id) => id !== ruleId),
        },
        changes: { selected_gift_variants: [selected[ruleId] ?? null, variantId] },
      });
    });
    // The engine keeps a choice only when the variant is one of the rule's gifts; the
    // transaction rolls back otherwise.
    const given = priced.lines.some(
      (line) =>
        line.is_gift && line.gift_promotion_rule_id === ruleId && line.variant_id === variantId,
    );
    if (!given) throw checkoutError('GIFT_NOT_SELECTABLE', 'variant_id');
    return presentCheckout(priced.row, priced.lines);
  };

  const storeCreditSet: OperationHandler<typeof checkoutStoreCreditSet> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const priced = await mutate(context, input, ({ row, settings }) => {
      if (row.customer_id !== shopper.customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
      if (input.use && !settings.allow_store_credit) {
        throw discountError('STORE_CREDIT_UNAVAILABLE', 'use');
      }
      const amount = input.use ? (input.amount ?? null) : null;
      return Promise.resolve({
        patch: { store_credit_requested: input.use, store_credit_requested_amount: amount },
        changes: { store_credit_requested: [row.store_credit_requested, input.use] },
      });
    });
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Loyalty points (F20.9, F20 §8.9, BR-F15-24) -------------------------------------------

  /** The points and amount of the checkout's loyalty discount (none: 0). */
  async function appliedLoyalty(checkoutId: string) {
    const rows = (await discountsOf(checkoutId)).filter(
      (d) => d.source === 'loyalty' && d.application_count !== null,
    );
    return {
      points: rows.reduce((total, d) => total + (d.application_count ?? 0), 0),
      amount: rows.reduce((total, d) => total + unitsOf(d.amount), 0n),
    };
  }

  const loyaltyQuote: OperationHandler<typeof checkoutLoyaltyQuote> = async (input, context) => {
    const row = await loadStorefrontCheckout(context, input.id);
    context.cache?.private();
    const decimals = await currencyDecimals(row.currency);
    const money = (units: bigint) => formatDecimal(roundCurrency(units, 1n, decimals), decimals);
    const applied = await appliedLoyalty(row.id);
    const now = deps.now();
    const ctx = await pricingContextOf(row, decimals, now);
    const lines = await linesOf(row.id);
    const variants = await deps.catalog.variants(
      row.channel_id,
      [...new Set(lines.flatMap((line) => line.variant_id ?? []))],
      now,
      row.customer_id,
    );
    const earnPoints = await deps.loyalty.earnPoints(
      ctx,
      await presentCheckout(row, lines),
      new Map(
        [...variants].map(([id, variant]) => [encodePublicId('var', id), variant.productKind]),
      ),
    );
    const shopper = context.customer;
    if (!shopper || row.customer_id !== shopper.customerId) {
      return {
        eligible: false,
        reason: 'not_signed_in' as const,
        min_points: 0,
        max_points: 0,
        step: 1,
        point_value: '0',
        currency: row.currency,
        spendable_points: 0,
        applied_points: 0,
        discount_amount: money(0n),
        earn_points: earnPoints,
        rewards: [],
      };
    }
    const quote = await deps.loyalty.quote(ctx, await loyaltyDiscountable(deps, row, now));
    const offers = await deps.loyalty.rewardOffers(
      ctx,
      await loyaltyDiscountable(deps, row, now, 'all'),
      context.request.localeHeader,
    );
    return {
      eligible: quote.eligible,
      reason: quote.reason as never,
      min_points: quote.minPoints,
      max_points: quote.maxPoints,
      step: quote.step,
      point_value: quote.pointValue,
      currency: row.currency,
      spendable_points: quote.spendable,
      applied_points: applied.points,
      discount_amount: money(applied.amount),
      earn_points: earnPoints,
      rewards: offers.map((offer) => ({
        ...offer.reward,
        applied: offer.applied,
        selected_variant_id: offer.selectedVariantId
          ? encodePublicId('var', offer.selectedVariantId)
          : null,
        eligible: offer.eligible,
        ineligible_reason: offer.reason as never,
        points_missing: offer.pointsMissing,
      })),
    };
  };

  const loyaltyPointsApply: OperationHandler<typeof checkoutLoyaltyPointsApply> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'UNAUTHENTICATED' });
    let before = 0;
    const priced = await mutate(context, input, async ({ row }) => {
      if (row.customer_id !== shopper.customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
      before = (await appliedLoyalty(row.id)).points;
      const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), deps.now());
      await deps.loyalty.hold(context, ctx, input.points, row.expires_at);
      return { force: true, changes: { loyalty_points: [before, input.points] } };
    });
    // BR-F20-31: the pipeline caps the hold at the program's share of the order; a request over
    // the cap is refused (the transaction rolls back).
    if ((await appliedLoyalty(priced.row.id)).points !== input.points) {
      throw loyaltyError('LOYALTY_REDEMPTION_LIMIT', 'points');
    }
    return presentCheckout(priced.row, priced.lines);
  };

  const loyaltyPointsRemove: OperationHandler<typeof checkoutLoyaltyPointsRemove> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const priced = await mutate(context, input, async ({ row }) => {
      if (row.customer_id !== shopper.customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
      const before = (await appliedLoyalty(row.id)).points;
      if (before === 0) return { silent: true };
      await deps.loyalty.release(context, row.id);
      return { force: true, changes: { loyalty_points: [before, 0] } };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const loyaltyRewardApply: OperationHandler<typeof checkoutLoyaltyRewardApply> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const priced = await mutate(context, input, async ({ row }) => {
      if (row.customer_id !== shopper.customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
      const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), deps.now());
      await deps.loyalty.holdReward(
        context,
        ctx,
        { rewardId: input.reward_id, variantId: input.selected_variant_id ?? null },
        row.expires_at,
      );
      return { force: true, changes: { loyalty_reward: [null, input.reward_id] } };
    });
    // The calculation released it: it does not apply to this cart (the transaction rolls back).
    const ctx = await pricingContextOf(
      priced.row,
      await currencyDecimals(priced.row.currency),
      deps.now(),
    );
    const offers = await deps.loyalty.rewardOffers(ctx, 0n, undefined);
    if (!offers.some((offer) => offer.applied && offer.reward.id === input.reward_id)) {
      throw loyaltyError('LOYALTY_REWARD_UNAVAILABLE', 'reward_id', {
        reason: 'below_minimum_order',
      });
    }
    return presentCheckout(priced.row, priced.lines);
  };

  const loyaltyRewardRemove: OperationHandler<typeof checkoutLoyaltyRewardRemove> = async (
    input,
    context,
  ) => {
    const shopper = context.customer;
    if (!shopper) throw new ApiError({ code: 'UNAUTHENTICATED' });
    const priced = await mutate(context, input, async ({ row }) => {
      if (row.customer_id !== shopper.customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
      if (!(await deps.loyalty.releaseReward(row.id, input.reward_id))) return { silent: true };
      return { force: true, changes: { loyalty_reward: [input.reward_id, null] } };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  // ---- Delivery (F15.6, §8.4) --------------------------------------------------------------

  const deliveryOptions: OperationHandler<typeof checkoutDeliveryOptions> = async (
    input,
    context,
  ) => {
    const row = await loadStorefrontCheckout(context, input.id);
    context.cache?.private();
    const now = deps.now();
    const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), now);
    if (input.locale) ctx.locale = input.locale;
    const listed = await deps.delivery.list(ctx, deliveryFactsOf(await linesOf(row.id)));
    const selected = ctx.delivery?.optionId ?? null;
    return {
      requires_shipping: listed.requires_shipping,
      needs_address: listed.needs_address,
      currency: listed.currency,
      options: listed.options
        .filter((option) => option.is_available)
        .map((option) => ({ ...option, is_selected: option.id === selected })),
      free_shipping: listed.free_shipping,
    };
  };

  /**
   * F13.11 near-miss hints (F13 §8.13): F13 evaluates the stored cart (lines at their step-1 base
   * prices, codes, customer, delivery) with hints on, in the checkout locale. Nothing is written.
   */
  /** The lines the discount engine reads from a stored checkout: no gifts, no bundle components. */
  async function storedDiscountLines(checkoutId: string): Promise<DiscountLine[]> {
    return (await linesOf(checkoutId))
      .filter((line) => line.line_kind !== 'bundle_component' && !line.is_gift)
      .map((line) => ({
        lineId: line.id,
        variantId: line.variant_id,
        productId: line.product_id,
        quantity: line.quantity,
        baseUnit: unitsOf(line.base_unit_price_amount),
        hasOverride: line.price_override_amount !== null,
        isGift: false,
      }));
  }

  const giftOptions: OperationHandler<typeof checkoutGiftOptions> = async (input, context) => {
    const row = await loadStorefrontCheckout(context, input.id);
    context.cache?.private();
    const settings = await loadCheckoutSettings(row.channel_id);
    const message = {
      enabled: settings.gift_message_enabled,
      max_length: settings.gift_message_max_length,
    };
    const engine = deps.steps.discounts;
    if (row.status !== 'active' || !engine.giftChoices) return { gifts: [], message };
    const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), deps.now());
    const choices = await engine.giftChoices(ctx, await storedDiscountLines(row.id));
    const variants = await deps.catalog.variants(
      row.channel_id,
      [...new Set(choices.flatMap((choice) => choice.variantIds))],
      deps.now(),
      row.customer_id,
    );
    return {
      gifts: choices.map((choice) => ({
        promotion_rule_id: encodePublicId('prr', choice.promotionRuleId),
        selected_variant_id: encodePublicId('var', choice.selected),
        // A gift the channel does not list gets no line (`checkout.gift_select` refuses it).
        options: choice.variantIds.flatMap((id) => {
          const variant = variants.get(id);
          return variant === undefined
            ? []
            : [
                {
                  variant_id: encodePublicId('var', id),
                  product_name: variant.productName,
                  variant_name: variant.variantName,
                },
              ];
        }),
      })),
      message,
    };
  };

  const discountHints: OperationHandler<typeof checkoutDiscountHints> = async (input, context) => {
    const row = await loadStorefrontCheckout(context, input.id);
    context.cache?.private();
    const engine = deps.steps.discounts;
    if (row.status !== 'active' || !engine.hints) return { hints: [] };
    const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), deps.now());
    if (input.locale) ctx.locale = input.locale;
    const delivery = await loadDelivery(row.id);
    const hints = await engine.hints(
      ctx,
      await storedDiscountLines(row.id),
      delivery === null ? null : unitsOf(delivery.quoted_price_amount),
    );
    return { hints };
  };

  const setDelivery: OperationHandler<typeof checkoutSetDelivery> = async (input, context) => {
    const priced = await mutate(context, input, async ({ row, lines }) => {
      const facts = deliveryFactsOf(lines);
      if (facts.lines.length === 0) throw checkoutError('SHIPPING_NOT_REQUIRED', 'option_id');
      const now = deps.now();
      const ctx = await pricingContextOf(row, await currencyDecimals(row.currency), now);
      const before = ctx.delivery?.optionId ?? null;
      const phone = await deliveryPhone(input.phone, row);
      const { option, snapshot } = await deps.delivery.validate(ctx, facts, {
        optionId: input.option_id,
        pickupPointId: input.pickup_point_id,
        phone,
      });
      await storeDelivery(
        row,
        option,
        snapshot,
        { pickupPointId: input.pickup_point_id ?? null, phone: phone ?? null },
        now,
      );
      return { changes: { delivery: [before, option.id] } };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  const deliveryClear: OperationHandler<typeof checkoutDeliveryClear> = async (input, context) => {
    const priced = await mutate(context, input, async ({ row }) => {
      const before = await loadDelivery(row.id);
      if (!(await clearDelivery(row.id))) return { silent: true };
      return { changes: { delivery: [before?.option_id ?? null, null] } };
    });
    return presentCheckout(priced.row, priced.lines);
  };

  /** Admin read: the stored values, no recalculation. */
  const adminGet: OperationHandler<typeof checkoutGet> = async (input, context) => {
    const row = await loadAdminCheckout(context, input.id);
    const now = deps.now();
    const stale = row.prices_expire_at === null || row.prices_expire_at <= now;
    return presentAdminCheckout(row, await linesOf(row.id), {
      stale: row.status === 'active' && stale,
    });
  };

  /** §9.4 `checkout.recalculate`: the pipeline under the row lock, forced on request. */
  const adminRecalculate: OperationHandler<typeof checkoutRecalculate> = async (input, context) => {
    const found = await loadAdminCheckout(context, input.id);
    const row = await selectCheckout(found.id, true);
    if (!row || row.status !== 'active') throw checkoutError('CHECKOUT_NOT_ACTIVE', 'id');
    const priced = await recalculate(pipeline, row, { force: input.force === true });
    if (priced.changed) {
      await emitUpdated(context, priced.row, priced.lines, {
        added: [],
        removed: [],
        quantity_changed: [],
      });
    }
    return presentAdminCheckout(priced.row, priced.lines);
  };

  /** §9.4 `checkout.metadata_update`: staff metadata, any status, no recalculation. */
  const adminMetadataUpdate: OperationHandler<typeof checkoutMetadataUpdate> = async (
    input,
    context,
  ) => {
    if (input.metadata === undefined && input.private_metadata === undefined) {
      throw new ApiError({ code: 'INVALID', field: 'metadata', details: { reason: 'required' } });
    }
    const found = await loadAdminCheckout(context, input.id);
    const row = await selectCheckout(found.id, true);
    if (!row) throw notFound();
    if (input.expected_version !== undefined) {
      assertExpectedVersion(row.version, input.expected_version);
    }
    let lineId: string | null = null;
    let published: Metadata = {};
    if (input.line_id !== undefined) {
      if (input.private_metadata !== undefined) {
        throw new ApiError({
          code: 'INVALID',
          field: 'private_metadata',
          details: { reason: 'not_on_lines' },
        });
      }
      const lines = await linesOf(row.id);
      const line = lines.find((l) => encodePublicId('chl', l.id) === input.line_id);
      if (!line) throw checkoutError('LINE_NOT_FOUND', 'line_id');
      published = patchMetadata(line.metadata, input.metadata ?? {});
      lineId = line.id;
      await db
        .update(schema.checkoutLine)
        .set({
          metadata: published,
          ...actorColumns(context, 'updated'),
          version: sql`${schema.checkoutLine.version} + 1`,
        })
        .where(eq(schema.checkoutLine.id, line.id));
    }
    const patch: Partial<typeof schema.checkout.$inferInsert> = {};
    if (lineId === null && input.metadata !== undefined) {
      published = patchMetadata(row.metadata, input.metadata);
      patch.metadata = published;
    }
    if (input.private_metadata !== undefined) {
      patch.private_metadata = patchMetadata(row.private_metadata, input.private_metadata);
    }
    const [updated] = await db
      .update(schema.checkout)
      .set({
        ...patch,
        ...actorColumns(context, 'updated'),
        version: sql`${schema.checkout.version} + 1`,
      })
      .where(eq(schema.checkout.id, row.id))
      .returning();
    const current = updated ?? row;
    await emitCheckoutEvent(context, 'checkout.metadata_updated', current, {
      checkout_id: encodePublicId('chk', current.id),
      channel_id: encodePublicId('chn', current.channel_id),
      line_id: lineId === null ? null : encodePublicId('chl', lineId),
      metadata: lineId === null && input.metadata === undefined ? current.metadata : published,
    });
    return presentAdminCheckout(current, await linesOf(current.id));
  };

  /** §8.11 `mark_recovered`: the first use of a recovery link. */
  async function markRecovered(
    context: OperationContext,
    row: CheckoutRow,
    source: string,
    copyId: string | null,
  ) {
    if (row.recovered_at !== null) return;
    await db
      .update(schema.checkout)
      .set({ recovered_at: deps.now(), recovery_source: source as RecoverySource })
      .where(eq(schema.checkout.id, row.id));
    await emitCheckoutEvent(context, 'checkout.recovered', row, {
      checkout_id: encodePublicId('chk', row.id),
      source,
      copy_checkout_id: copyId === null ? null : encodePublicId('chk', copyId),
    });
  }

  /** §8.11 `copy_lines`: a new cart with the shopper's own lines of `row` (no email or address). */
  async function copyLines(context: OperationContext, row: CheckoutRow) {
    const lines = await db
      .select({ variantId: schema.checkoutLine.variant_id, quantity: schema.checkoutLine.quantity })
      .from(schema.checkoutLine)
      .where(
        and(
          eq(schema.checkoutLine.checkout_id, row.id),
          eq(schema.checkoutLine.is_gift, false),
          sql`${schema.checkoutLine.bundle_parent_line_id} is null`,
          sql`${schema.checkoutLine.variant_id} is not null`,
        ),
      )
      .orderBy(schema.checkoutLine.sort_index);
    const made = await create(
      {
        channel: encodePublicId('chn', row.channel_id),
        ...(row.locale === null ? {} : { locale: row.locale }),
        lines: lines.map((line) => ({
          variant_id: encodePublicId('var', line.variantId as string),
          quantity: line.quantity,
        })),
      },
      context,
    );
    const copyId = decodePublicId('chk', made.id) as string;
    await db
      .update(schema.checkout)
      .set({ origin: 'recovery_copy', recovered_from_checkout_id: row.id })
      .where(eq(schema.checkout.id, copyId));
    // §8.11 copy_lines: the promo codes come along, re-validated; a code that no longer applies
    // is left out rather than failing the recovery.
    let current = made;
    for (const promo of row.promo_codes) {
      try {
        current = await promoCodeAdd({ id: made.id, code: promo.code }, context);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
      }
    }
    return { made: current, copyId };
  }

  /**
   * The code of a recovery link (§8.11, 03 C-02) on a cart: added like a typed promo code. A code
   * that needs to know who the shopper is stays on the cart and is tried again once it does; any
   * other refusal is reported and leaves the cart as it was.
   */
  async function applyLinkCode(context: OperationContext, checkoutId: string, code: string) {
    const row = await selectCheckout(checkoutId, true);
    if (!row) throw notFound('id');
    const wanted = normalizeCode(code) ?? code.toUpperCase();
    const keep = async (pending: string | null) => {
      if (row.pending_voucher_code === pending) return;
      await db
        .update(schema.checkout)
        .set({ pending_voucher_code: pending })
        .where(eq(schema.checkout.id, row.id));
    };
    const outcome = (status: 'applied' | 'pending' | 'rejected', errorCode: string | null) => ({
      code: wanted,
      status,
      error_code: errorCode,
    });
    if (row.promo_codes.some((promo) => promo.code === wanted)) {
      await keep(null);
      return { checkout: null, voucher: outcome('applied', null) };
    }
    try {
      const checkout = await promoCodeAdd({ id: encodePublicId('chk', row.id), code }, context);
      await keep(null);
      return { checkout, voucher: outcome('applied', null) };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const errorCode = error.items[0]?.code ?? 'INVALID';
      // A code for a customer or email the cart does not have yet waits for it.
      const waits =
        errorCode === 'VOUCHER_REQUIRES_EMAIL' ||
        (errorCode === 'VOUCHER_ASSIGNED_TO_OTHER_CUSTOMER' && row.customer_id === null);
      await keep(waits ? wanted : null);
      return { checkout: null, voucher: outcome(waits ? 'pending' : 'rejected', errorCode) };
    }
  }

  /** After the shopper became known: the pending code of a recovery link is tried again. */
  async function withPendingCode<C>(
    context: OperationContext,
    row: CheckoutRow,
    presented: C,
  ): Promise<C | Awaited<ReturnType<typeof presentCheckout>>> {
    if (row.pending_voucher_code === null) return presented;
    const applied = await applyLinkCode(context, row.id, row.pending_voucher_code);
    return applied.checkout ?? presented;
  }

  const recover: OperationHandler<typeof checkoutRecover> = async (input, context) => {
    const environment = environmentOf(context);
    context.cache?.private();
    const verified = verifyRecoveryToken(deps.recoveryKey, environment.id, input.token, deps.now());
    if (!verified) throw customerError('INVALID_TOKEN', 'token');
    if (verified.expired) throw customerError('TOKEN_EXPIRED', 'token');
    const { payload } = verified;
    const row = await selectCheckout(payload.c, true);
    if (
      !row ||
      row.recovery_token !== payload.n ||
      !(await keyAllowsChannel(context, row.channel_id))
    ) {
      throw customerError('INVALID_TOKEN', 'token');
    }
    if (row.status === 'completed') throw checkoutError('ALREADY_COMPLETED', 'token');
    const result = async (
      restored: Awaited<ReturnType<typeof presentCheckout>>,
      by: OperationContext,
      full = false,
    ) => {
      const applied = input.voucher_code
        ? await applyLinkCode(by, decodePublicId('chk', restored.id) as string, input.voucher_code)
        : null;
      return {
        checkout: applied?.checkout ?? restored,
        requires_sign_in: false,
        requires_sign_in_for_full_restore: full,
        email_hint: null,
        voucher: applied?.voucher ?? null,
      };
    };
    if (row.status !== 'active') {
      const { made, copyId } = await copyLines(context, row);
      await markRecovered(context, row, payload.src, copyId);
      return result(made, context);
    }
    const own = row.customer_id === null || context.customer?.customerId === row.customer_id;
    if (own) {
      await markRecovered(context, row, payload.src, null);
      const settings = await loadCheckoutSettings(row.channel_id);
      const touched = await touchAndBump(context, row, settings);
      const priced = await recalculate(pipeline, touched);
      return result(await presentCheckout(priced.row, priced.lines), context);
    }
    const settings = await loadCheckoutSettings(row.channel_id);
    if (settings.recovery_restores_customer_checkout === 'require_sign_in') {
      return {
        checkout: null,
        requires_sign_in: true,
        requires_sign_in_for_full_restore: false,
        email_hint: maskEmail(row.email),
        voucher: null,
      };
    }
    const guest: OperationContext = { ...context };
    delete guest.customer;
    const { made, copyId } = await copyLines(guest, row);
    await markRecovered(context, row, payload.src, copyId);
    return result(made, guest, true);
  };

  return {
    detailsUpdate,
    recover,
    create,
    get,
    touch,
    linesAdd,
    linesUpdate,
    linesDelete,
    acknowledgePriceChanges,
    emailUpdate,
    metadataUpdate,
    shippingAddressUpdate,
    billingAddressUpdate,
    addressFromAccount,
    customerAttach,
    customerDetach,
    promoCodeAdd,
    promoCodeRemove,
    giftCardAdd,
    giftCardRemove,
    giftDecline,
    giftRestore,
    giftSelect,
    storeCreditSet,
    loyaltyQuote,
    loyaltyPointsApply,
    loyaltyPointsRemove,
    loyaltyRewardApply,
    loyaltyRewardRemove,
    deliveryOptions,
    discountHints,
    giftOptions,
    setDelivery,
    deliveryClear,
    complete: completionHandler(deps, pipeline).storefrontComplete,
    adminComplete: completionHandler(deps, pipeline).adminComplete,
    adminGet,
    adminRecalculate,
    adminMetadataUpdate,
  };
}
