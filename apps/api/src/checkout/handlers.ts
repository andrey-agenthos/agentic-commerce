import {
  checkoutError,
  encodePublicId,
  type checkoutEmailUpdate,
  type checkoutGet,
  type checkoutLinesAdd,
  type checkoutLinesDelete,
  type checkoutLinesUpdate,
  type checkoutTouch,
  type storefrontCheckoutCreate,
  type storefrontCheckoutGet,
  type storefrontCheckoutMetadataUpdate,
} from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { environmentOf } from '../attributes/support.js';
import { normalizeEmail } from '../customers/rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { resolveStorefrontChannel } from '../storefront/channel.js';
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
import { linesOf, recalculate, type PipelineDeps } from './pricing/pipeline.js';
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
  type CheckoutRow,
  type LineRow,
} from './store.js';

// F15 §9.2 Storefront operations of F15.1 (create, get, touch, lines, email, metadata) and the
// Admin `checkout.get`. Every mutation locks the checkout row, checks it is mutable, applies its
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
};

export function checkoutHandlers(deps: CheckoutDependencies) {
  const pipeline: PipelineDeps = { catalog: deps.catalog, steps: deps.steps, now: deps.now };

  const lineContext = (
    context: OperationContext,
    checkout: CheckoutRow,
    settings: CheckoutSettings,
  ): LineContext => ({ context, checkout, settings, catalog: deps.catalog, now: deps.now() });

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
    const priced = await recalculate(pipeline, touched);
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

  const create: OperationHandler<typeof storefrontCheckoutCreate> = async (input, context) => {
    environmentOf(context);
    const channel = await resolveStorefrontChannel(context, {
      channel: input.channel,
      locale: input.locale,
    });
    if (input.metadata) assertStorefrontMetadata(input.metadata, 'metadata');
    const email = input.email === undefined ? null : normalizeEmail(input.email);
    const settings = await loadCheckoutSettings(channel.id);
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
      await addLines(lineContext(context, row, settings), [], input.lines, noLineChanges());
      const [{ count } = { count: 0 }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(schema.checkoutLine)
        .where(eq(schema.checkoutLine.checkout_id, row.id));
      const [updated] = await db
        .update(schema.checkout)
        .set({
          expires_at: expiresAt({ lineCount: count, customerId: null, email }, settings, now),
        })
        .where(eq(schema.checkout.id, row.id))
        .returning();
      row = updated ?? row;
    }
    const priced = await recalculate(pipeline, row, { force: true });
    await emitCheckoutEvent(context, 'checkout.created', priced.row, {
      checkout: await eventCheckout(priced.row, priced.lines),
      channel_id: encodePublicId('chn', priced.row.channel_id),
    });
    if (email !== null) await emitEmailCaptured(context, priced.row);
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
        last_activity_at: now,
        expires_at: expiresAt(
          { lineCount: row.line_count, customerId: row.customer_id, email: row.email },
          settings,
          now,
        ),
      })
      .where(eq(schema.checkout.id, row.id))
      .returning({ last_activity_at: schema.checkout.last_activity_at });
    return {
      last_activity_at: (updated?.last_activity_at ?? now).toISOString(),
      // F10 reservations join with F15.7.
      reservation_expires_at: null,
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

  /** Admin read: the stored values, no recalculation. */
  const adminGet: OperationHandler<typeof checkoutGet> = async (input, context) => {
    const row = await loadAdminCheckout(context, input.id);
    const now = deps.now();
    const stale = row.prices_expire_at === null || row.prices_expire_at <= now;
    return presentAdminCheckout(row, await linesOf(row.id), {
      stale: row.status === 'active' && stale,
    });
  };

  return {
    create,
    get,
    touch,
    linesAdd,
    linesUpdate,
    linesDelete,
    emailUpdate,
    metadataUpdate,
    adminGet,
  };
}
