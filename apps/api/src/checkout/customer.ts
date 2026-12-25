import { randomBytes } from 'node:crypto';
import {
  MAX_LINE_QUANTITY,
  checkoutError,
  customerError,
  encodePublicId,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import type { OperationContext } from '../gateway/handlers.js';
import { inputOfAccountAddress, validateAddress, type CheckoutAddress } from './addresses.js';
import { canonical, perBundle, type LinesChanged } from './lines.js';
import type { CheckoutCatalog, CheckoutCustomers, CheckoutStock } from './ports.js';
import { linesOf } from './pricing/pipeline.js';
import type { CheckoutSettings } from './settings.js';
import { actorColumns, emitCheckoutEvent, type CheckoutRow, type LineRow } from './store.js';

// F15 §8.10 customer attach & cart merge, and detach (BR-F15-11). The caller holds the lock of
// the checkout being attached; the previous cart of the customer is locked here.

export type MergeResult = {
  mergedCheckoutId: string | null;
  linesMerged: number;
  linesSkipped: number;
};

export type AttachOutcome = {
  patch: Partial<typeof schema.checkout.$inferInsert>;
  changes: Record<string, [unknown, unknown]>;
  merge: MergeResult;
  /** The first email of the checkout came with the account (`checkout.email_captured`). */
  emailCaptured: boolean;
};

export type AttachDeps = {
  customers: CheckoutCustomers;
  catalog: CheckoutCatalog;
  /** F10: the merged cart's reservations are given back (F15.7). */
  stock?: Pick<CheckoutStock, 'release'>;
  now: Date;
};

/**
 * A line that takes part in a merge: a standard line or a bundle parent (BR-F15-06, with its
 * components), of a variant, not a gift, component or override.
 */
const mergeable = (line: LineRow) =>
  (line.line_kind === 'standard' || line.line_kind === 'bundle_parent') &&
  !line.is_gift &&
  line.bundle_parent_line_id === null &&
  line.price_override_amount === null &&
  line.variant_id !== null;

const mergeKey = (line: LineRow) =>
  `${line.line_kind}|${line.variant_id ?? ''}|${canonical(line.metadata)}|${canonical(line.bundle_component_ref)}`;

/** The columns copied from a line of the previous cart (prices follow on recalculation). */
function copyOf(line: LineRow, checkoutId: string, sortIndex: number) {
  return {
    checkout_id: checkoutId,
    variant_id: line.variant_id,
    product_id: line.product_id,
    line_kind: line.line_kind,
    quantity: line.quantity,
    sort_index: sortIndex,
    added_from: 'merge' as const,
    metadata: line.metadata,
    product_name: line.product_name,
    variant_name: line.variant_name,
    sku: line.sku,
    is_shipping_required: line.is_shipping_required,
    unit_weight_grams: line.unit_weight_grams,
    tax_class_id: line.tax_class_id,
    thumbnail_asset_id: line.thumbnail_asset_id,
    compare_at_unit_price_amount: line.compare_at_unit_price_amount,
    base_unit_price_amount: line.base_unit_price_amount,
    prior_unit_price_amount: line.prior_unit_price_amount,
    bundle_component_ref: line.bundle_component_ref,
  };
}

/** §8.10 P: the customer's most recent other active cart with lines in the channel, locked. */
async function previousCart(row: CheckoutRow, customerId: string): Promise<CheckoutRow | null> {
  const [previous] = await db
    .select()
    .from(schema.checkout)
    .where(
      sql`${schema.checkout.customer_id} = ${customerId}
        and ${schema.checkout.channel_id} = ${row.channel_id}
        and ${schema.checkout.status} = 'active'
        and ${schema.checkout.deleted_at} is null
        and ${schema.checkout.id} <> ${row.id}
        and ${schema.checkout.line_count} > 0`,
    )
    .orderBy(sql`${schema.checkout.last_activity_at} desc`)
    .limit(1)
    .for('update');
  return previous ?? null;
}

/**
 * §8.10 merge of the previous cart P into G: a line with the same merge key (kind, variant,
 * metadata and, for a bundle, its stored choices) adds its quantity, cascading to a bundle's
 * components (capped at the allowed maximum); another line is copied with its components while
 * G has room for all of them (`max_lines`); the rest is skipped. Promo codes are carried over with F15.5 (F13); gift cards
 * never are (tender ownership is per checkout).
 */
async function mergeLines(
  context: OperationContext,
  target: CheckoutRow,
  previous: CheckoutRow,
  settings: CheckoutSettings,
  deps: AttachDeps,
  changed: LinesChanged,
): Promise<{ merged: number; skipped: number }> {
  const targetLines = await linesOf(target.id);
  const sourceLines = (await linesOf(previous.id)).filter((line) => !line.is_gift);
  const childrenOf = (lines: readonly LineRow[], parent: LineRow) =>
    lines.filter((line) => line.bundle_parent_line_id === parent.id);
  const variantIds = [
    ...new Set(sourceLines.flatMap((line) => (line.variant_id ? [line.variant_id] : []))),
  ];
  const variants = await deps.catalog.variants(
    target.channel_id,
    variantIds,
    deps.now,
    target.customer_id,
  );
  const byKey = new Map(targetLines.filter(mergeable).map((line) => [mergeKey(line), line]));
  let count = targetLines.length;
  let sortIndex = targetLines.reduce((max, line) => Math.max(max, line.sort_index), -1);
  let merged = 0;
  let skipped = 0;
  for (const line of sourceLines) {
    // A bundle's components go with their parent.
    if (line.bundle_parent_line_id !== null && line.line_kind === 'bundle_component') continue;
    if (!mergeable(line)) {
      skipped += 1;
      continue;
    }
    const match = byKey.get(mergeKey(line));
    if (match) {
      const variant = variants.get(line.variant_id as string);
      const max = Math.min(
        settings.max_quantity_per_line ?? MAX_LINE_QUANTITY,
        variant?.maxQuantity ?? MAX_LINE_QUANTITY,
        MAX_LINE_QUANTITY,
      );
      const quantity = Math.min(match.quantity + line.quantity, max);
      if (quantity !== match.quantity) {
        await setQuantity(context, match.id, quantity);
        changed.quantity_changed.push(match.id);
        // BR-F15-06: the parent's quantity cascades to its components.
        for (const child of childrenOf(targetLines, match)) {
          const next = perBundle(child, match) * quantity;
          if (next === child.quantity) continue;
          await setQuantity(context, child.id, next);
          child.quantity = next;
          changed.quantity_changed.push(child.id);
        }
        match.quantity = quantity;
      }
      merged += 1;
      continue;
    }
    const children = childrenOf(sourceLines, line);
    if (count + 1 + children.length > settings.max_lines) {
      skipped += 1;
      continue;
    }
    sortIndex += 1;
    const [inserted] = await db
      .insert(schema.checkoutLine)
      .values({ ...copyOf(line, target.id, sortIndex), ...actorColumns(context, 'created') })
      .returning();
    if (!inserted) continue;
    byKey.set(mergeKey(inserted), inserted);
    changed.added.push(inserted.id);
    for (const child of children) {
      sortIndex += 1;
      const [copied] = await db
        .insert(schema.checkoutLine)
        .values({
          ...copyOf(child, target.id, sortIndex),
          bundle_parent_line_id: inserted.id,
          ...actorColumns(context, 'created'),
        })
        .returning();
      if (copied) {
        targetLines.push(copied);
        changed.added.push(copied.id);
      }
    }
    count += 1 + children.length;
    merged += 1;
  }
  return { merged, skipped };
}

async function setQuantity(context: OperationContext, id: string, quantity: number) {
  await db
    .update(schema.checkoutLine)
    .set({
      quantity,
      ...actorColumns(context, 'updated'),
      version: sql`${schema.checkoutLine.version} + 1`,
    })
    .where(eq(schema.checkoutLine.id, id));
}

/** The account's default address as a checkout snapshot, when it validates for the channel. */
async function defaultAddress(
  deps: AttachDeps,
  customerId: string,
  addressId: string | null,
  settings: CheckoutSettings,
  field: string,
): Promise<CheckoutAddress | null> {
  if (addressId === null) return null;
  const address = await deps.customers.address(customerId, addressId);
  if (!address) return null;
  try {
    return await validateAddress(inputOfAccountAddress(address), settings, { field });
  } catch {
    // A default address that no longer passes the channel's rules is not prefilled.
    return null;
  }
}

/**
 * §8.10 `customer_attach(G, c)`: checks (BR-F15-11), account email and default addresses per the
 * channel settings, and the cart merge. Returns the columns to set on G; P is expired here and
 * `checkout.expired` emitted for it.
 */
export async function attachCustomer(
  context: OperationContext,
  row: CheckoutRow,
  customerId: string,
  settings: CheckoutSettings,
  deps: AttachDeps,
  changed: LinesChanged,
): Promise<AttachOutcome> {
  const none: MergeResult = { mergedCheckoutId: null, linesMerged: 0, linesSkipped: 0 };
  if (row.customer_id === customerId) {
    return { patch: {}, changes: {}, merge: none, emailCaptured: false };
  }
  if (row.customer_id !== null) throw checkoutError('CHECKOUT_OWNED_BY_OTHER_CUSTOMER', 'id');
  const customer = await deps.customers.customer(customerId);
  if (!customer) throw customerError('CUSTOMER_TOKEN_INVALID');
  if (customer.status !== 'active') throw customerError('ACCOUNT_DISABLED');

  const patch: Partial<typeof schema.checkout.$inferInsert> = { customer_id: customerId };
  const changes: Record<string, [unknown, unknown]> = {
    customer_id: [null, encodePublicId('cus', customerId)],
  };
  let emailCaptured = false;
  if (customer.email !== null && (settings.use_account_email || row.email === null)) {
    if (customer.email !== row.email) {
      patch.email = customer.email;
      changes['email'] = [row.email, customer.email];
      if (row.email_captured_at === null) {
        patch.email_captured_at = deps.now;
        emailCaptured = true;
      }
    }
  }
  if (settings.prefill_addresses_from_account) {
    if (row.shipping_address === null) {
      const shipping = await defaultAddress(
        deps,
        customerId,
        customer.defaultShippingAddressId,
        settings,
        'shipping_address',
      );
      if (shipping) {
        patch.shipping_address = shipping;
        changes['shipping_address'] = [null, 'account'];
      }
    }
    if (row.billing_address === null) {
      const billing = await defaultAddress(
        deps,
        customerId,
        customer.defaultBillingAddressId,
        settings,
        'billing_address',
      );
      if (billing) {
        patch.billing_address = billing;
        patch.billing_same_as_shipping = false;
        changes['billing_address'] = [null, 'account'];
      }
    }
  }

  let merge = none;
  const previous = await previousCart(row, customerId);
  if (previous && settings.cart_merge_strategy === 'merge') {
    const { merged, skipped } = await mergeLines(context, row, previous, settings, deps, changed);
    await db
      .update(schema.checkout)
      .set({
        status: 'expired',
        merged_into_checkout_id: row.id,
        version: sql`${schema.checkout.version} + 1`,
        ...actorColumns(context, 'updated'),
      })
      .where(eq(schema.checkout.id, previous.id));
    // F10 reservations of P are given back; F13 discount reservations only exist from
    // `prepare_for_payment` on (F15.9) and lapse with their TTL; F20 holds with F20.
    await deps.stock?.release(previous.id);
    await emitCheckoutEvent(context, 'checkout.expired', previous, {
      checkout_id: encodePublicId('chk', previous.id),
      channel_id: encodePublicId('chn', previous.channel_id),
      reason: 'merged',
      merged_into: encodePublicId('chk', row.id),
    });
    merge = { mergedCheckoutId: previous.id, linesMerged: merged, linesSkipped: skipped };
  }
  return { patch, changes, merge, emailCaptured };
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** A fresh 22-character base62 recovery nonce (§5.1 `recovery_token`). */
export function recoveryNonce(): string {
  return [...randomBytes(22)].map((byte) => BASE62[byte % 62]).join('');
}

/**
 * BR-F15-11 detach (sign-out): the customer is cleared, the email kept, store credit removed and
 * the recovery nonce rotated so outstanding links stop working. Loyalty holds go with F15.5.
 */
export function detachPatch(row: CheckoutRow): {
  patch: Partial<typeof schema.checkout.$inferInsert>;
  changes: Record<string, [unknown, unknown]>;
} {
  if (row.customer_id === null) return { patch: {}, changes: {} };
  return {
    patch: {
      customer_id: null,
      store_credit_requested: false,
      store_credit_requested_amount: null,
      recovery_token: row.recovery_token === null ? null : recoveryNonce(),
    },
    changes: { customer_id: [encodePublicId('cus', row.customer_id), null] },
  };
}
