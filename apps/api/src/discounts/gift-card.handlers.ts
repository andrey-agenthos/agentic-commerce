import { hashPassword, verifyPassword } from '@commerce/auth';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  DEFAULT_GIFT_CARD_MAX_BALANCE,
  discountError,
  MAX_GIFT_CARD_EXPORT_ROWS,
  encodePublicId,
  resolveList,
  type GiftCard,
  type giftCardActivate,
  type giftCardAddNote,
  type giftCardAdjustBalance,
  type giftCardBulkActivate,
  type giftCardBulkCreate,
  type giftCardBulkDeactivate,
  type giftCardBulkDelete,
  type giftCardCreate,
  type giftCardCurrencies,
  type giftCardDeactivate,
  type giftCardDelete,
  type giftCardEvents,
  type giftCardExport,
  type giftCardFindByCode,
  type giftCardGet,
  type giftCardLiabilityReport,
  type giftCardList,
  type giftCardResend,
  type giftCardResetPin,
  type giftCardRevealCode,
  type giftCardTagList,
  type giftCardUpdate,
  type ListSpec,
  type Predicate,
  type storefrontGiftCardCheckBalance,
} from '@commerce/contracts';
import { and, db, eq, newId, schema, sql } from '@commerce/db';
import { predicateToSql, type FilterColumns } from '../attributes/sql-filter.js';
import {
  diffFields,
  emit,
  environmentOf,
  invalid,
  notFound,
  writeAudit,
} from '../attributes/support.js';
import {
  CommittedFailure,
  type OperationContext,
  type OperationHandler,
} from '../gateway/handlers.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import {
  customCode,
  generateGiftCardCode,
  generatePin,
  maskCode,
  MIN_CUSTOM_CODE_LENGTH,
} from './gift-card-codes.js';
import { deliveryEmail, requestDelivery } from './gift-card-delivery.js';
import {
  attemptsBlocked,
  emitBalanceChanged,
  findCardByCode,
  gcId,
  isExpired,
  PIN_ATTEMPTS,
  PIN_LOCK_SECONDS,
  postLedger,
  presentEvent,
  recordFailedAttempt,
  type CardRow,
} from './gift-cards.js';
import { numeric, units } from './money.js';
import type { DiscountDependencies } from './ports.js';
import { loadSettings } from './settings.js';
import { omit } from './util.js';
import { constraintError, inList } from './voucher.handlers.js';

// F13 §9.4 gift card operations and §9.7 `gift_card.check_balance` (slice F13.12).

type Settings = schema.DiscountSettingsRow;
type CardInsert = typeof schema.giftCard.$inferInsert;
type CreateInput = Parameters<OperationHandler<typeof giftCardCreate>>[0];
export type PurchaseOrigin = {
  orderId: string;
  orderLineId: string;
  variantId: string | null;
  channelId: string;
  /** A physical card (shipped): `pending` until its line is fulfilled, never emailed (§8.11.5). */
  physical?: boolean;
};
type UpdateInput = Parameters<OperationHandler<typeof giftCardUpdate>>[0];

/** The name of the violated constraint of a database error (walking `cause`). */
function constraintOf(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current !== null && typeof current === 'object'; depth += 1) {
    const name = (current as { constraint?: unknown }).constraint;
    if (typeof name === 'string') return name;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const escapeLike = (text: string) => text.replaceAll(/[%_\\]/g, '\\$&');
/** Columns that never go into an audit entry or an event. */
const SECRET_COLUMNS = new Set(['code_hash', 'code_ciphertext', 'pin_hash']);
const auditable = (row: CardRow) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !SECRET_COLUMNS.has(key)));

export const GIFT_CARD_CHANGE_FIELDS = [
  'status',
  'expires_at',
  'issued_to_customer_id',
  'issued_to_email',
  'recipient_name',
  'recipient_email',
  'sender_name',
  'personal_message',
  'usable_channel_ids',
  'metadata',
  'deactivation_reason',
] as const;

const LIST_SPEC: ListSpec = {
  filters: {
    status: ['eq', 'neq', 'in', 'nin'],
    currency: ['eq', 'in'],
    source: ['eq', 'in'],
    is_promotional: ['eq'],
    current_balance: ['eq', 'gt', 'gte', 'lt', 'lte', 'between'],
    issued_to_customer_id: ['eq', 'in'],
    code_last4: ['eq', 'in'],
    expires_at: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    created_at: ['gt', 'gte', 'lt', 'lte', 'between'],
    last_used_at: ['gt', 'gte', 'lt', 'lte', 'between', 'is_null'],
    batch_id: ['eq', 'in'],
    tag: ['eq', 'in'],
  },
  sortable: ['created_at', 'current_balance', 'expires_at', 'last_used_at'],
  defaultSort: [{ field: 'created_at', direction: 'desc' }],
};
const SORT_COLUMNS: SortColumns = {
  id: sql`id`,
  created_at: sql`created_at`,
  current_balance: sql`current_balance_amount`,
  expires_at: sql`expires_at`,
  last_used_at: sql`last_used_at`,
};
const FILTER_COLUMNS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'gc' },
  status: { expr: sql`status`, type: 'text' },
  currency: { expr: sql`currency`, type: 'text' },
  source: { expr: sql`source`, type: 'text' },
  is_promotional: { expr: sql`is_promotional`, type: 'boolean' },
  current_balance: { expr: sql`current_balance_amount`, type: 'number' },
  issued_to_customer_id: { expr: sql`issued_to_customer_id`, type: 'uuid', prefix: 'cus' },
  code_last4: { expr: sql`code_last4`, type: 'text' },
  expires_at: { expr: sql`expires_at`, type: 'timestamp' },
  created_at: { expr: sql`created_at`, type: 'timestamp' },
  last_used_at: { expr: sql`last_used_at`, type: 'timestamp' },
  batch_id: { expr: sql`batch_id`, type: 'uuid', prefix: 'dcb' },
};
const EVENT_LIST_SPEC: ListSpec = {
  filters: {
    type: ['eq', 'neq', 'in', 'nin'],
    order_id: ['eq', 'in'],
    occurred_at: ['gt', 'gte', 'lt', 'lte', 'between'],
  },
  sortable: ['occurred_at'],
  defaultSort: [{ field: 'occurred_at', direction: 'desc' }],
};
const EVENT_SORT: SortColumns = { id: sql`id`, occurred_at: sql`occurred_at` };
const EVENT_FILTERS: FilterColumns = {
  id: { expr: sql`id`, type: 'uuid', prefix: 'gce' },
  type: { expr: sql`type`, type: 'text' },
  order_id: { expr: sql`order_id`, type: 'uuid', prefix: 'ord' },
  occurred_at: { expr: sql`occurred_at`, type: 'timestamp' },
};

/** Takes a top-level `tag` condition off the list filter (a subquery, not a column). */
function takeTagFilter(predicate: Predicate | undefined): {
  rest: Predicate | undefined;
  tags: string[];
} {
  const tags: string[] = [];
  const take = (node: Predicate): Predicate | undefined => {
    if (node.kind === 'compare' && node.path === 'tag') {
      if (node.op !== 'eq' && node.op !== 'in')
        throw invalid('filter.tag', 'operator_not_supported');
      for (const value of Array.isArray(node.value) ? node.value : [node.value])
        tags.push(String(value));
      return undefined;
    }
    if (node.kind === 'and') {
      const kept = node.items.map(take).filter((item): item is Predicate => item !== undefined);
      return kept.length === 0 ? undefined : { kind: 'and', items: kept };
    }
    if (JSON.stringify(node).includes('"path":"tag"'))
      throw invalid('filter', 'relation_filter_must_be_top_level');
    return node;
  };
  return { rest: predicate === undefined ? undefined : take(predicate), tags };
}

/** The `gift_card.list` conditions (filter, tag filter, search) of an environment. */
function cardWhere(
  environmentId: string,
  filter: Predicate | undefined,
  search: string | undefined,
) {
  const like = search ? `%${escapeLike(search)}%` : undefined;
  const searched = like
    ? sql`(code_last4 = ${(search ?? '').toUpperCase().slice(-4)} or issued_to_email::text ilike ${like} or recipient_email::text ilike ${like} or external_reference ilike ${like})`
    : sql`true`;
  const split = takeTagFilter(filter);
  const tagCondition =
    split.tags.length === 0
      ? sql`true`
      : sql`id in (select gift_card_id from gift_card_tag where name in (${sql.join(
          split.tags.map((tag) => sql`${tag}::citext`),
          sql`, `,
        )}))`;
  return sql`environment_id = ${environmentId} and ${predicateToSql(split.rest, FILTER_COLUMNS)} and ${searched} and ${tagCondition}`;
}

const csvCell = (value: unknown): string => {
  const text =
    value === null || value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : typeof value === 'number' || typeof value === 'boolean'
          ? String(value)
          : JSON.stringify(value);
  // A leading =, +, - or @ would be a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

// ---------------------------------------------------------------------------------------------
// Presentation

export async function presentCards(rows: readonly CardRow[]): Promise<GiftCard[]> {
  if (rows.length === 0) return [];
  const tags = await db
    .select({ id: schema.giftCardTag.gift_card_id, name: schema.giftCardTag.name })
    .from(schema.giftCardTag)
    .where(sql`${schema.giftCardTag.gift_card_id} in (${inList(rows.map((row) => row.id))})`)
    .orderBy(schema.giftCardTag.name);
  const byCard = new Map<string, string[]>();
  for (const tag of tags) byCard.set(tag.id, [...(byCard.get(tag.id) ?? []), tag.name]);
  return rows.map((row) => ({
    id: gcId(row.id),
    masked_code: maskCode(row.code_last4),
    code_last4: row.code_last4,
    code_prefix: row.code_prefix,
    currency: row.currency,
    initial_balance: row.initial_balance_amount,
    current_balance: row.current_balance_amount,
    status: row.status,
    is_promotional: row.is_promotional,
    expires_at: iso(row.expires_at),
    source: row.source,
    source_order_id: row.source_order_id ? encodePublicId('ord', row.source_order_id) : null,
    bought_in_channel_id: row.bought_in_channel_id
      ? encodePublicId('chn', row.bought_in_channel_id)
      : null,
    usable_channel_ids: row.usable_channel_ids.map((id) => encodePublicId('chn', id)),
    issued_to_customer_id: row.issued_to_customer_id
      ? encodePublicId('cus', row.issued_to_customer_id)
      : null,
    issued_to_email: row.issued_to_email,
    recipient_name: row.recipient_name,
    recipient_email: row.recipient_email,
    sender_name: row.sender_name,
    personal_message: row.personal_message,
    send_at: iso(row.send_at),
    delivery_status: row.delivery_status,
    has_pin: row.pin_hash !== null,
    batch_id: row.batch_id ? encodePublicId('dcb', row.batch_id) : null,
    activated_at: iso(row.activated_at),
    deactivated_at: iso(row.deactivated_at),
    deactivation_reason: row.deactivation_reason,
    last_used_at: iso(row.last_used_at),
    locked_until: iso(row.locked_until),
    external_reference: row.external_reference,
    tags: byCard.get(row.id) ?? [],
    metadata: row.metadata,
    private_metadata: row.private_metadata,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  }));
}

export async function presentCard(row: CardRow): Promise<GiftCard> {
  const [card] = await presentCards([row]);
  if (!card) throw new ApiError({ code: 'INTERNAL' });
  return card;
}

export async function eventData(row: CardRow) {
  return omit(await presentCard(row), 'private_metadata');
}

async function recentEvents(cardId: string) {
  const rows = await db
    .select()
    .from(schema.giftCardEvent)
    .where(eq(schema.giftCardEvent.gift_card_id, cardId))
    .orderBy(sql`${schema.giftCardEvent.occurred_at} desc, ${schema.giftCardEvent.id} desc`)
    .limit(20);
  return rows.map(presentEvent);
}

// ---------------------------------------------------------------------------------------------
// Expiry (§8.11.4, BR-F13-41)

function addPeriod(from: Date, value: number, unit: string): Date {
  const at = new Date(from);
  switch (unit) {
    case 'day':
      at.setUTCDate(at.getUTCDate() + value);
      break;
    case 'week':
      at.setUTCDate(at.getUTCDate() + 7 * value);
      break;
    case 'year':
      at.setUTCFullYear(at.getUTCFullYear() + value);
      break;
    default:
      at.setUTCMonth(at.getUTCMonth() + value);
  }
  return at;
}

/** The store default of a new card: promotional months, else never / period / fixed date (end of that day, UTC). */
export function defaultExpiry(
  settings: Settings,
  isPromotional: boolean,
  issuedAt: Date,
): Date | null {
  if (isPromotional && settings.promotional_gift_card_expiry_months) {
    return addPeriod(issuedAt, settings.promotional_gift_card_expiry_months, 'month');
  }
  switch (settings.gift_card_expiry_type) {
    case 'period':
      return settings.gift_card_expiry_period_value
        ? addPeriod(
            issuedAt,
            settings.gift_card_expiry_period_value,
            settings.gift_card_expiry_period_unit ?? 'month',
          )
        : null;
    case 'fixed_date':
      return settings.gift_card_expiry_fixed_date
        ? new Date(`${settings.gift_card_expiry_fixed_date}T23:59:59.999Z`)
        : null;
    case 'never':
      return null;
  }
}

/** BR-F13-41: a non-promotional card may not expire before `issued_at + gift_card_min_expiry_months`. */
export function checkExpiry(
  settings: Settings,
  card: { is_promotional: boolean },
  issuedAt: Date,
  expiresAt: Date | null,
): void {
  if (expiresAt === null || card.is_promotional) return;
  const months = settings.gift_card_min_expiry_months;
  if (months && expiresAt < addPeriod(issuedAt, months, 'month')) {
    throw discountError('GIFT_CARD_EXPIRY_TOO_SHORT', 'expires_at', {
      min_expiry_months: months,
      min_expires_at: addPeriod(issuedAt, months, 'month').toISOString(),
    });
  }
}

/** The cap of an initial or adjusted balance in a currency (4-decimal units). */
/**
 * §8.11.2 the PIN of a card that has one: a wrong or missing PIN counts against the card and 5
 * failures lock it for an hour (the write survives the refused request); a right one resets the
 * count. True for a card without PIN. Shared by `gift_card.check_balance` and the F15 attach.
 */
export async function verifyCardPin(
  deps: Pick<DiscountDependencies, 'audit'>,
  context: OperationContext,
  card: CardRow,
  pin: string | undefined,
  at: Date,
): Promise<boolean> {
  if (!card.pin_hash) return true;
  const verified = pin !== undefined && (await verifyPassword(card.pin_hash, pin));
  if (!verified) {
    const attempts = card.failed_attempts + 1;
    const lock = attempts >= PIN_ATTEMPTS;
    await db
      .update(schema.giftCard)
      .set({
        failed_attempts: lock ? 0 : attempts,
        ...(lock ? { locked_until: new Date(at.getTime() + PIN_LOCK_SECONDS * 1000) } : {}),
      })
      .where(eq(schema.giftCard.id, card.id));
    if (lock) {
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.locked',
        action: 'execute',
        resource: { type: 'gift_card', id: card.id, display: maskCode(card.code_last4) },
        context: { reason: 'pin_attempts' },
      });
    }
    return false;
  }
  if (card.failed_attempts > 0) {
    await db
      .update(schema.giftCard)
      .set({ failed_attempts: 0 })
      .where(eq(schema.giftCard.id, card.id));
  }
  return true;
}

const balanceCap = (settings: Settings, currency: string): bigint =>
  units(settings.gift_card_max_balance[currency] ?? DEFAULT_GIFT_CARD_MAX_BALANCE) ?? 0n;

// ---------------------------------------------------------------------------------------------
// Handlers

export function giftCardHandlers(deps: DiscountDependencies) {
  const mail = { keys: deps.giftCardKeys, mailer: deps.giftCardMailer };
  async function findCard(
    environmentId: string,
    ref: string,
    options: { lock?: boolean; field?: string } = {},
  ): Promise<CardRow> {
    let where;
    if (ref.startsWith('ext:')) where = eq(schema.giftCard.external_reference, ref.slice(4));
    else {
      const id = decodePublicId('gc', ref);
      if (id === undefined) throw notFound(options.field);
      where = eq(schema.giftCard.id, id);
    }
    const query = db
      .select()
      .from(schema.giftCard)
      .where(and(eq(schema.giftCard.environment_id, environmentId), where))
      .limit(1);
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row) throw notFound(options.field);
    return row;
  }

  /** Channel public ids → raw uuids; each must exist and use the card's currency. */
  async function usableChannels(ids: readonly string[], currency: string): Promise<string[]> {
    const raw = ids.map((id, index) => {
      const decoded = decodePublicId('chn', id);
      if (decoded === undefined)
        throw invalid(`usable_channel_ids[${String(index)}]`, 'invalid_id');
      return decoded;
    });
    const unique = [...new Set(raw)];
    const found = await deps.references.channels(unique);
    for (const [index, id] of raw.entries()) {
      const channel = found.find((entry) => entry.id === id);
      if (!channel)
        throw new ApiError({
          code: 'INVALID_REFERENCE',
          field: `usable_channel_ids[${String(index)}]`,
        });
      if (channel.currency !== currency)
        throw invalid(`usable_channel_ids[${String(index)}]`, 'currency_mismatch');
    }
    return unique;
  }

  function customerOf(ref: string | null | undefined): string | null | undefined {
    if (ref === undefined || ref === null) return ref;
    const id = decodePublicId('cus', ref);
    if (id === undefined) throw invalid('issued_to_customer_id', 'invalid_id');
    return id;
  }

  async function writeTags(environmentId: string, cardId: string, tags: readonly string[]) {
    await db.delete(schema.giftCardTag).where(eq(schema.giftCardTag.gift_card_id, cardId));
    const unique = [...new Map(tags.map((tag) => [tag.toLowerCase(), tag])).values()];
    if (unique.length > 0) {
      await db
        .insert(schema.giftCardTag)
        .values(
          unique.map((name) => ({ environment_id: environmentId, gift_card_id: cardId, name })),
        );
    }
  }

  async function tagsOf(cardId: string): Promise<string[]> {
    const rows = await db
      .select({ name: schema.giftCardTag.name })
      .from(schema.giftCardTag)
      .where(eq(schema.giftCardTag.gift_card_id, cardId))
      .orderBy(schema.giftCardTag.name);
    return rows.map((row) => row.name);
  }

  const now = () => deps.now();

  // ---- create ---------------------------------------------------------------------------------
  /**
   * `bulk` (`gift_card.bulk_create`): the batch, source `bulk` and the initial status of its cards.
   * `purchase` (F13.13 §8.11.5): the card a paid order line bought, with its order, line, variant
   * and channel; `source = purchase`.
   */
  async function create(
    input: CreateInput,
    context: OperationContext,
    bulk?: { batchId: string; status: 'active' | 'deactivated' },
    purchase?: PurchaseOrigin,
  ) {
    const environment = environmentOf(context);
    const settings = await loadSettings(environment.id);
    const issuedAt = now();
    const currencies = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from channel where currency_code = ${input.currency}`,
    );
    if ((currencies.rows[0]?.n ?? 0) === 0) throw invalid('currency', 'no_channel_with_currency');
    const initial = units(input.initial_balance) ?? 0n;
    if (initial <= 0n) throw invalid('initial_balance', 'must_be_positive');
    if (initial > balanceCap(settings, input.currency)) {
      throw invalid('initial_balance', 'above_max_balance', {
        max: numeric(balanceCap(settings, input.currency)),
      });
    }
    let expiresAt: Date | null;
    if (input.expires_at === undefined)
      expiresAt = defaultExpiry(settings, input.is_promotional, issuedAt);
    else expiresAt = input.expires_at === null ? null : new Date(input.expires_at);
    if (expiresAt !== null && expiresAt <= issuedAt)
      throw invalid('expires_at', 'must_be_in_the_future');
    checkExpiry(settings, { is_promotional: input.is_promotional }, issuedAt, expiresAt);
    const sendAt = input.send_at ? new Date(input.send_at) : null;
    if (sendAt && sendAt.getTime() > issuedAt.getTime() + 365 * 86_400_000)
      throw invalid('send_at', 'too_far_ahead');
    const channels = input.usable_channel_ids
      ? await usableChannels(input.usable_channel_ids, input.currency)
      : [];
    const requirePin = input.require_pin ?? settings.gift_card_require_pin;
    const pin = requirePin ? generatePin() : null;
    const recipient = input.recipient_email ?? null;
    const physical = purchase?.physical === true;
    // §8.11.5: an e-card bought without a recipient goes to the buyer; a physical card is shipped.
    const target = physical
      ? null
      : (recipient ?? (purchase ? (input.issued_to_email ?? null) : null));
    let delivery: CardInsert['delivery_status'] = 'not_required';
    if (target !== null && sendAt && sendAt > issuedAt) delivery = 'scheduled';
    else if (target !== null && (input.send_now || purchase)) delivery = 'pending';

    let custom: ReturnType<typeof customCode> = null;
    if (input.code) {
      custom = customCode(input.code, settings.gift_card_code_prefix);
      if (custom === null) throw invalid('code', 'invalid_characters');
      if (custom.normalized.length < MIN_CUSTOM_CODE_LENGTH)
        throw invalid('code', 'too_short', { min_length: MIN_CUSTOM_CODE_LENGTH });
    }
    const base: Omit<CardInsert, 'code_hash' | 'code_ciphertext' | 'code_last4'> = {
      environment_id: environment.id,
      code_prefix: custom ? null : settings.gift_card_code_prefix,
      pin_hash: pin === null ? null : await hashPassword(pin),
      currency: input.currency,
      initial_balance_amount: numeric(initial),
      // The `issued` entry below brings the balance to `initial` (BR-F13-40) and the version to 1.
      current_balance_amount: '0',
      version: 0,
      status: 'active',
      is_promotional: input.is_promotional,
      expires_at: expiresAt,
      source: bulk ? 'bulk' : purchase ? 'purchase' : input.source,
      batch_id: bulk?.batchId ?? null,
      source_order_id: purchase?.orderId ?? null,
      source_order_line_id: purchase?.orderLineId ?? null,
      source_variant_id: purchase?.variantId ?? null,
      bought_in_channel_id: purchase?.channelId ?? null,
      usable_channel_ids: channels,
      issued_to_customer_id: customerOf(input.issued_to_customer_id) ?? null,
      issued_to_email: input.issued_to_email ?? null,
      recipient_name: input.recipient_name ?? null,
      recipient_email: recipient,
      sender_name: input.sender_name ?? null,
      personal_message: input.personal_message ?? null,
      send_at: sendAt,
      delivery_status: delivery,
      activated_at: issuedAt,
      ...(physical ? { status: 'pending' as const, activated_at: null } : {}),
      ...(bulk?.status === 'deactivated'
        ? { status: 'deactivated' as const, deactivated_at: issuedAt, activated_at: null }
        : {}),
      external_reference: input.external_reference ?? null,
      metadata: input.metadata ?? {},
      private_metadata: input.private_metadata ?? {},
      created_by_type: context.principal.actor.type,
      created_by_id: context.principal.actor.id,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    };
    let row: CardRow | undefined;
    let display = '';
    for (let attempt = 0; attempt < 5 && !row; attempt += 1) {
      const code = custom ?? generateGiftCardCode(settings);
      display = code.display;
      try {
        // A savepoint, so a collision of a generated code can be retried.
        [row] = await db.transaction(() =>
          db
            .insert(schema.giftCard)
            .values({
              ...base,
              id: newId(),
              code_hash: deps.giftCardKeys.hash(environment.id, code.normalized),
              code_ciphertext: deps.giftCardKeys.seal(environment.id, code.display),
              code_last4: code.last4,
            })
            .returning(),
        );
      } catch (error) {
        const mapped = constraintError(error, 'code');
        if (mapped instanceof ApiError && mapped.items[0]?.code === 'UNIQUE') {
          const extref = constraintOf(error) === 'ux_gift_card_extref';
          if (extref) throw new ApiError({ code: 'UNIQUE', field: 'external_reference' });
          if (custom) throw mapped;
          continue;
        }
        if (mapped instanceof ApiError && mapped.items[0]?.code === 'INVALID_REFERENCE')
          throw new ApiError({ code: 'INVALID_REFERENCE', field: 'issued_to_customer_id' });
        throw mapped;
      }
    }
    if (!row) throw new ApiError({ code: 'INTERNAL' });
    if (input.tags) await writeTags(environment.id, row.id, input.tags);
    const issued = await postLedger(
      row,
      {
        type: 'issued',
        delta: initial,
        data: { source: purchase ? 'purchase' : input.source },
      },
      context,
    );
    row = issued.card;
    if (input.note) await postLedger(row, { type: 'note_added', note: input.note }, context);
    await writeAudit(deps.audit, context, {
      operation: 'gift_card.create',
      action: 'create',
      resource: { type: 'gift_card', id: row.id, display: maskCode(row.code_last4) },
      after: auditable(row),
    });
    await emit(context, 'gift_card.issued', row.id, await eventData(row));
    await emitBalanceChanged(context, row, issued.event);
    // §7.5 send now: the code goes out at once; a scheduled send waits for the delivery job.
    if (row.status === 'active' && row.delivery_status === 'pending') {
      const sent = await requestDelivery(mail, row, context, { kind: 'send', at: issuedAt });
      row = sent.card;
    }
    return { ...(await presentCard(row)), code: display, pin };
  }

  // ---- update ---------------------------------------------------------------------------------
  async function update(input: UpdateInput, context: OperationContext) {
    const environment = environmentOf(context);
    const settings = await loadSettings(environment.id);
    const current = await findCard(environment.id, input.id, { lock: true, field: 'id' });
    if (input.expected_version !== undefined)
      assertExpectedVersion(current.version, input.expected_version);
    const changes: Partial<CardInsert> = {
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    };
    const entries: Parameters<typeof postLedger>[1][] = [];
    const at = now();
    if (input.expires_at !== undefined) {
      const next = input.expires_at === null ? null : new Date(input.expires_at);
      if ((next?.getTime() ?? null) !== (current.expires_at?.getTime() ?? null)) {
        if (next !== null && next <= at) throw invalid('expires_at', 'must_be_in_the_future');
        checkExpiry(settings, current, current.created_at, next);
        changes.expires_at = next;
        entries.push({
          type: 'expiry_updated',
          data: { old_expires_at: iso(current.expires_at), new_expires_at: iso(next) },
        });
        // §7.4: an extended expiry reopens an expired card.
        if (current.status === 'expired') changes.status = 'active';
      }
    }
    if (input.issued_to_customer_id !== undefined) {
      const next = customerOf(input.issued_to_customer_id) ?? null;
      if (next !== current.issued_to_customer_id) {
        changes.issued_to_customer_id = next;
        entries.push(
          next === null
            ? {
                type: 'unassigned_from_customer',
                data: {
                  customer_id: current.issued_to_customer_id
                    ? encodePublicId('cus', current.issued_to_customer_id)
                    : null,
                },
              }
            : { type: 'assigned_to_customer', data: { customer_id: encodePublicId('cus', next) } },
        );
      }
    }
    for (const field of [
      'issued_to_email',
      'recipient_name',
      'recipient_email',
      'sender_name',
      'personal_message',
    ] as const) {
      if (input[field] !== undefined) changes[field] = input[field];
    }
    if (input.usable_channel_ids !== undefined)
      changes.usable_channel_ids = await usableChannels(input.usable_channel_ids, current.currency);
    if (input.metadata !== undefined) changes.metadata = input.metadata;
    if (input.private_metadata !== undefined) changes.private_metadata = input.private_metadata;
    let tagChange: [string[], string[]] | null = null;
    if (input.tags !== undefined) {
      const before = await tagsOf(current.id);
      await writeTags(environment.id, current.id, input.tags);
      const after = await tagsOf(current.id);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        tagChange = [before, after];
        entries.push({ type: 'tags_updated', data: { tags: after } });
      }
    }
    let updated: CardRow;
    try {
      const [row] = await db
        .update(schema.giftCard)
        .set({ ...changes, version: sql`${schema.giftCard.version} + 1` })
        .where(eq(schema.giftCard.id, current.id))
        .returning();
      if (!row) throw notFound('id');
      updated = row;
    } catch (error) {
      const mapped = constraintError(error, 'issued_to_customer_id');
      throw mapped instanceof ApiError && mapped.items[0]?.code === 'INVALID_REFERENCE'
        ? new ApiError({ code: 'INVALID_REFERENCE', field: 'issued_to_customer_id' })
        : mapped;
    }
    const diff = diffFields(current, updated, GIFT_CARD_CHANGE_FIELDS);
    if (tagChange) diff['tags'] = tagChange;
    if (Object.keys(diff).length > 0 && entries.length === 0)
      entries.push({ type: 'updated', data: { fields: Object.keys(diff) } });
    for (const entry of entries) await postLedger(updated, entry, context);
    // An expired card whose balance was forfeited gets it back when the expiry is extended.
    if (current.status === 'expired' && updated.status === 'active') {
      const forfeited = await db.execute<{ amount: string | null }>(sql`
        select (coalesce(-sum(balance_delta_amount) filter (where type = 'expired'), 0)
          - coalesce(sum(balance_delta_amount) filter (where type = 'reversed' and reason = 'expiry_extended'), 0))::text as amount
        from gift_card_event where gift_card_id = ${current.id}`);
      const amount = units(forfeited.rows[0]?.amount) ?? 0n;
      if (amount > 0n) {
        const posted = await postLedger(
          updated,
          { type: 'reversed', delta: amount, reason: 'expiry_extended' },
          context,
        );
        updated = posted.card;
        await emitBalanceChanged(context, updated, posted.event);
      }
    }
    await writeAudit(deps.audit, context, {
      operation: 'gift_card.update',
      action: 'update',
      resource: { type: 'gift_card', id: updated.id, display: maskCode(updated.code_last4) },
      before: auditable(current),
      after: auditable(updated),
    });
    if (Object.keys(diff).length > 0)
      await emit(context, 'gift_card.updated', updated.id, await eventData(updated), diff);
    return presentCard(updated);
  }

  // ---- status ---------------------------------------------------------------------------------
  async function setStatus(
    ref: string,
    target: 'active' | 'deactivated',
    reason: string | null,
    context: OperationContext,
  ): Promise<CardRow> {
    const environment = environmentOf(context);
    const current = await findCard(environment.id, ref, { lock: true, field: 'id' });
    const at = now();
    const allowed =
      target === 'active'
        ? (current.status === 'pending' || current.status === 'deactivated') &&
          !isExpired(current, at)
        : current.status === 'pending' || current.status === 'active';
    if (!allowed) {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: {
          from: current.status,
          operation: target === 'active' ? 'activate' : 'deactivate',
        },
      });
    }
    const posted = await postLedger(
      current,
      { type: target === 'active' ? 'activated' : 'deactivated', reason },
      context,
      target === 'active'
        ? { status: 'active', activated_at: at, deactivated_at: null, deactivation_reason: null }
        : { status: 'deactivated', deactivated_at: at, deactivation_reason: reason },
    );
    await writeAudit(deps.audit, context, {
      operation: target === 'active' ? 'gift_card.activate' : 'gift_card.deactivate',
      action: 'update',
      resource: { type: 'gift_card', id: current.id, display: maskCode(current.code_last4) },
      before: auditable(current),
      after: auditable(posted.card),
      ...(reason ? { context: { reason } } : {}),
    });
    await emit(
      context,
      target === 'active' ? 'gift_card.activated' : 'gift_card.deactivated',
      current.id,
      await eventData(posted.card),
    );
    return posted.card;
  }

  async function deleteOne(row: CardRow, context: OperationContext): Promise<void> {
    const used = await db.execute<{ n: number }>(sql`
      select count(*)::int as n from gift_card_event
      where gift_card_id = ${row.id} and balance_delta_amount is not null and type not in ('issued', 'bought')`);
    const touched = used.rows[0]?.n ?? 0;
    if (touched > 0 || row.current_balance_amount !== row.initial_balance_amount) {
      throw new ApiError({
        code: 'DEPENDENCY',
        details: { blockers: [{ type: 'gift_card_event', count: Math.max(touched, 1) }] },
      });
    }
    await db.delete(schema.giftCard).where(eq(schema.giftCard.id, row.id));
    await writeAudit(deps.audit, context, {
      operation: 'gift_card.delete',
      action: 'delete',
      resource: { type: 'gift_card', id: row.id, display: maskCode(row.code_last4) },
      before: auditable(row),
    });
    await emit(context, 'gift_card.deleted', row.id, {
      id: gcId(row.id),
      code_last4: row.code_last4,
      currency: row.currency,
    });
  }

  async function bulk(refs: readonly string[], run: (ref: string) => Promise<unknown>) {
    const results: { id: string; ok: boolean; error?: { code: string } }[] = [];
    for (const ref of refs) {
      try {
        await db.transaction(() => run(ref));
        results.push({ id: ref, ok: true });
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        results.push({ id: ref, ok: false, error: { code: error.items[0]?.code ?? 'INTERNAL' } });
      }
    }
    return { results };
  }

  async function detail(row: CardRow) {
    return { ...(await presentCard(row)), recent_events: await recentEvents(row.id) };
  }

  return {
    create: ((input, context) => create(input, context)) satisfies OperationHandler<
      typeof giftCardCreate
    >,

    bulkCreate: (async (input, context) => {
      const environment = environmentOf(context);
      const [batch] = await db
        .insert(schema.discountCodeBatch)
        .values({
          environment_id: environment.id,
          target: 'gift_card',
          kind: 'generate',
          status: 'running',
          params: { ...input },
          requested_count: input.count,
          started_at: now(),
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!batch) throw new ApiError({ code: 'INTERNAL' });
      const lines = ['code,balance,currency,expires_at'];
      for (let index = 0; index < input.count; index += 1) {
        const card = await create(
          {
            currency: input.currency,
            initial_balance: input.balance,
            is_promotional: input.is_promotional,
            source: 'manual',
            require_pin: false,
            send_now: false,
            ...(input.expires_at === undefined ? {} : { expires_at: input.expires_at }),
            ...(input.tags ? { tags: input.tags } : {}),
            ...(input.usable_channel_ids ? { usable_channel_ids: input.usable_channel_ids } : {}),
          },
          context,
          { batchId: batch.id, status: input.status },
        );
        lines.push(
          [card.code, card.initial_balance, card.currency, card.expires_at ?? ''].join(','),
        );
      }
      await db
        .update(schema.discountCodeBatch)
        .set({ status: 'completed', created_count: input.count, completed_at: now() })
        .where(eq(schema.discountCodeBatch.id, batch.id));
      const id = encodePublicId('dcb', batch.id);
      return {
        batch_id: id,
        created_count: input.count,
        file_name: `gift-cards-${id}.csv`,
        content: `${lines.join('\n')}\n`,
      };
    }) satisfies OperationHandler<typeof giftCardBulkCreate>,
    /** F13.13: issues one purchased card (the `gift_cards.issue` job). */
    issuePurchased: (input: CreateInput, context: OperationContext, purchase: PurchaseOrigin) =>
      create(input, context, undefined, purchase),
    update: update satisfies OperationHandler<typeof giftCardUpdate>,

    resend: (async (input, context) => {
      const environment = environmentOf(context);
      const card = await findCard(environment.id, input.id, { lock: true, field: 'id' });
      const at = now();
      if (card.status !== 'active' || isExpired(card, at)) {
        throw new ApiError({
          code: 'STATE_TRANSITION',
          details: { from: card.status, operation: 'resend' },
        });
      }
      const email = input.email ?? null;
      if (email === null && deliveryEmail(card) === null) throw invalid('email', 'no_recipient');
      let channelId: string | null = null;
      if (input.channel_id) {
        channelId = decodePublicId('chn', input.channel_id) ?? null;
        const [channel] = channelId ? await deps.references.channels([channelId]) : [];
        if (!channel) throw new ApiError({ code: 'INVALID_REFERENCE', field: 'channel_id' });
        if (channel.currency !== card.currency) throw invalid('channel_id', 'currency_mismatch');
      }
      const { card: sent, outcome } = await requestDelivery(mail, card, context, {
        kind: card.send_count === 0 ? 'send' : 'resend',
        at,
        email,
        channelId,
      });
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.resend',
        action: 'execute',
        resource: { type: 'gift_card', id: card.id, display: maskCode(card.code_last4) },
        before: auditable(card),
        after: auditable(sent),
        context: { email: email ?? deliveryEmail(card) },
      });
      if (email !== null && email !== card.recipient_email) {
        await emit(context, 'gift_card.updated', card.id, await eventData(sent), {
          recipient_email: [card.recipient_email, sent.recipient_email],
        });
      }
      return { queued: outcome === 'queued', outcome, gift_card: await presentCard(sent) };
    }) satisfies OperationHandler<typeof giftCardResend>,

    export: (async (input, context) => {
      const environment = environmentOf(context);
      if (input.include_codes) {
        if (!context.principal.permissions.has('gift_cards:reveal_code')) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            details: { required: 'gift_cards:reveal_code' },
          });
        }
        if (context.via && 'mcp_session_id' in context.via) {
          throw new ApiError({
            code: 'PERMISSION_DENIED',
            field: 'include_codes',
            details: { reason: 'secret_reveal_not_allowed_over_mcp' },
          });
        }
      }
      let where;
      if (input.ids) {
        const ids = input.ids.map((ref, index) => {
          const id = decodePublicId('gc', ref);
          if (id === undefined) throw invalid(`ids[${String(index)}]`, 'invalid_id');
          return id;
        });
        where = sql`environment_id = ${environment.id} and id in (${inList(ids)})`;
      } else {
        const list = resolveList(
          { first: 1, filter: input.filter, search: input.search },
          LIST_SPEC,
        );
        where = cardWhere(environment.id, list.filter, list.search);
      }
      const counted = await db.execute<{ n: number }>(
        sql`select count(*)::int as n from gift_card where ${where}`,
      );
      const total = counted.rows[0]?.n ?? 0;
      if (total > MAX_GIFT_CARD_EXPORT_ROWS) {
        throw invalid('filter', 'too_many_rows', { max: MAX_GIFT_CARD_EXPORT_ROWS, count: total });
      }
      const query = db
        .select()
        .from(schema.giftCard)
        .where(where)
        .orderBy(schema.giftCard.created_at, schema.giftCard.id);
      // Revealing writes a ledger entry per card: lock them like gift_card.reveal_code does.
      const rows = await (input.include_codes ? query.for('update') : query);
      const cards = await presentCards(rows);
      const header = [
        'id',
        'code',
        'currency',
        'initial_balance',
        'current_balance',
        'status',
        'is_promotional',
        'expires_at',
        'source',
        'source_order_id',
        'issued_to_email',
        'recipient_email',
        'delivery_status',
        'batch_id',
        'tags',
        'last_used_at',
        'created_at',
      ];
      const lines = [header.join(',')];
      for (const [index, card] of cards.entries()) {
        const row = rows[index];
        if (!row) continue;
        let code = card.masked_code;
        if (input.include_codes) {
          code = deps.giftCardKeys.open(environment.id, row.code_ciphertext);
          await postLedger(row, { type: 'code_revealed', reason: 'export' }, context);
        }
        lines.push(
          [
            card.id,
            code,
            card.currency,
            card.initial_balance,
            card.current_balance,
            card.status,
            card.is_promotional,
            card.expires_at,
            card.source,
            card.source_order_id,
            card.issued_to_email,
            card.recipient_email,
            card.delivery_status,
            card.batch_id,
            card.tags.join(' '),
            card.last_used_at,
            card.created_at,
          ]
            .map(csvCell)
            .join(','),
        );
      }
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.export',
        action: 'execute',
        resource: { type: 'gift_card_export', id: environment.id, display: 'gift cards' },
        context: { row_count: cards.length, include_codes: input.include_codes },
      });
      const stamp = now().toISOString().slice(0, 10);
      return {
        format: 'csv' as const,
        file_name: `gift-cards-${stamp}.csv`,
        row_count: cards.length,
        content: `${lines.join('\r\n')}\r\n`,
      };
    }) satisfies OperationHandler<typeof giftCardExport>,

    get: (async (input, context) => {
      const environment = environmentOf(context);
      return detail(await findCard(environment.id, input.id, { field: 'id' }));
    }) satisfies OperationHandler<typeof giftCardGet>,

    findByCode: (async (input, context) => {
      const environment = environmentOf(context);
      const actor = context.principal.actor.id ?? context.request.ip;
      const limit = await deps.abuse.consume(`gift_card_lookup:${environment.id}:${actor}`, 60, 60);
      if (!limit.allowed) {
        throw discountError('GIFT_CARD_RATE_LIMITED', 'code', {
          retry_after_seconds: limit.retryAfterSeconds,
        });
      }
      const settings = await loadSettings(environment.id);
      const row = await findCardByCode(
        deps.giftCardKeys,
        environment.id,
        input.code,
        settings.gift_card_code_prefix,
      );
      if (!row) throw notFound('code');
      return detail(row);
    }) satisfies OperationHandler<typeof giftCardFindByCode>,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, LIST_SPEC);
      const cursorQuery = {
        op: 'gift_card.list',
        filter: input.filter ?? null,
        search: list.search,
        sort: list.sort,
      };
      const after = list.after ? context.cursors.verify(list.after, cursorQuery) : undefined;
      const base = cardWhere(environment.id, list.filter, list.search);
      const found = await db.execute<{ id: string }>(sql`
        select id, created_at, current_balance_amount as current_balance, expires_at, last_used_at from gift_card
        where ${base} and ${after ? keysetWhere(list.sort, after, SORT_COLUMNS) : sql`true`}
        order by ${orderBy(list.sort, SORT_COLUMNS)}
        limit ${list.first + 1}`);
      const page = buildPage(found.rows, list, cursorQuery, context.cursors);
      let total: number | undefined;
      if (list.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from gift_card where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      const ids = page.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.giftCard)
              .where(sql`${schema.giftCard.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: await presentCards(
          ids.map((id) => byId.get(id)).filter((row): row is CardRow => row !== undefined),
        ),
        page_info: page.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof giftCardList>,

    activate: (async (input, context) =>
      presentCard(
        await setStatus(input.id, 'active', input.reason ?? null, context),
      )) satisfies OperationHandler<typeof giftCardActivate>,
    deactivate: (async (input, context) =>
      presentCard(
        await setStatus(input.id, 'deactivated', input.reason, context),
      )) satisfies OperationHandler<typeof giftCardDeactivate>,
    bulkActivate: (async (input, context) =>
      bulk(input.ids, (ref) =>
        setStatus(ref, 'active', input.reason ?? null, context),
      )) satisfies OperationHandler<typeof giftCardBulkActivate>,
    bulkDeactivate: (async (input, context) =>
      bulk(input.ids, (ref) =>
        setStatus(ref, 'deactivated', input.reason, context),
      )) satisfies OperationHandler<typeof giftCardBulkDeactivate>,

    adjustBalance: (async (input, context) => {
      const environment = environmentOf(context);
      const settings = await loadSettings(environment.id);
      const current = await findCard(environment.id, input.id, { lock: true, field: 'id' });
      if (input.expected_version !== undefined)
        assertExpectedVersion(current.version, input.expected_version);
      const balance = units(current.current_balance_amount) ?? 0n;
      const delta =
        input.delta !== undefined
          ? (units(input.delta) ?? 0n)
          : (units(input.new_balance) ?? 0n) - balance;
      if (delta === 0n)
        throw invalid(input.delta !== undefined ? 'delta' : 'new_balance', 'no_change');
      const next = balance + delta;
      if (next < 0n)
        throw invalid('delta', 'negative_balance', { balance: current.current_balance_amount });
      const cap = balanceCap(settings, current.currency);
      if (next > cap) throw invalid('delta', 'above_max_balance', { max: numeric(cap) });
      const posted = await postLedger(
        current,
        { type: 'balance_adjusted', delta, reason: input.reason },
        context,
        {
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        },
      );
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.adjust_balance',
        action: 'update',
        resource: { type: 'gift_card', id: current.id, display: maskCode(current.code_last4) },
        before: auditable(current),
        after: auditable(posted.card),
        context: { reason: input.reason, delta: numeric(delta) },
      });
      await emitBalanceChanged(context, posted.card, posted.event);
      return presentCard(posted.card);
    }) satisfies OperationHandler<typeof giftCardAdjustBalance>,

    revealCode: (async (input, context) => {
      const environment = environmentOf(context);
      const card = await findCard(environment.id, input.id, { lock: true, field: 'id' });
      const code = deps.giftCardKeys.open(environment.id, card.code_ciphertext);
      await postLedger(card, { type: 'code_revealed', reason: input.reason }, context);
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.reveal_code',
        action: 'execute',
        resource: { type: 'gift_card', id: card.id, display: maskCode(card.code_last4) },
        context: { reason: input.reason },
      });
      return { code };
    }) satisfies OperationHandler<typeof giftCardRevealCode>,

    resetPin: (async (input, context) => {
      const environment = environmentOf(context);
      const card = await findCard(environment.id, input.id, { lock: true, field: 'id' });
      const pin = generatePin();
      const posted = await postLedger(
        card,
        { type: 'updated', data: { pin_reset: true } },
        context,
        {
          pin_hash: await hashPassword(pin),
          failed_attempts: 0,
          locked_until: null,
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        },
      );
      await writeAudit(deps.audit, context, {
        operation: 'gift_card.reset_pin',
        action: 'execute',
        resource: { type: 'gift_card', id: card.id, display: maskCode(card.code_last4) },
      });
      await emit(context, 'gift_card.updated', card.id, await eventData(posted.card), {
        has_pin: [card.pin_hash !== null, true],
      });
      return { pin };
    }) satisfies OperationHandler<typeof giftCardResetPin>,

    addNote: (async (input, context) => {
      const environment = environmentOf(context);
      const card = await findCard(environment.id, input.id, { lock: true, field: 'id' });
      const posted = await postLedger(card, { type: 'note_added', note: input.note }, context);
      return presentEvent(posted.event);
    }) satisfies OperationHandler<typeof giftCardAddNote>,

    events: (async (input, context) => {
      const environment = environmentOf(context);
      const card = await findCard(environment.id, input.gift_card_id, { field: 'gift_card_id' });
      const page = resolveList(input, EVENT_LIST_SPEC);
      const cursorQuery = {
        op: 'gift_card.events',
        card: card.id,
        filter: input.filter ?? null,
        sort: page.sort,
      };
      const after = page.after ? context.cursors.verify(page.after, cursorQuery) : undefined;
      const base = sql`gift_card_id = ${card.id} and ${predicateToSql(page.filter, EVENT_FILTERS)}`;
      const found = await db.execute<{ id: string }>(sql`
        select id, occurred_at from gift_card_event
        where ${base} and ${after ? keysetWhere(page.sort, after, EVENT_SORT) : sql`true`}
        order by ${orderBy(page.sort, EVENT_SORT)} limit ${page.first + 1}`);
      const built = buildPage(found.rows, page, cursorQuery, context.cursors);
      const ids = built.items.map((item) => item.id);
      const rows =
        ids.length === 0
          ? []
          : await db
              .select()
              .from(schema.giftCardEvent)
              .where(sql`${schema.giftCardEvent.id} in (${inList(ids)})`);
      const byId = new Map(rows.map((row) => [row.id, row]));
      let total: number | undefined;
      if (page.includeTotal) {
        const counted = await db.execute<{ n: string }>(
          sql`select count(*)::text as n from gift_card_event where ${base}`,
        );
        total = Number(counted.rows[0]?.n ?? 0);
      }
      return {
        items: ids
          .map((id) => byId.get(id))
          .filter((row): row is schema.GiftCardEventRow => row !== undefined)
          .map(presentEvent),
        page_info: built.page_info,
        ...(total === undefined ? {} : { total_count: total }),
      };
    }) satisfies OperationHandler<typeof giftCardEvents>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      await deleteOne(
        await findCard(environment.id, input.id, { lock: true, field: 'id' }),
        context,
      );
      return { deleted: true as const };
    }) satisfies OperationHandler<typeof giftCardDelete>,

    bulkDelete: (async (input, context) => {
      const environment = environmentOf(context);
      return bulk(input.ids, async (ref) =>
        deleteOne(await findCard(environment.id, ref, { lock: true, field: 'ids' }), context),
      );
    }) satisfies OperationHandler<typeof giftCardBulkDelete>,

    tags: (async (input, context) => {
      const environment = environmentOf(context);
      const prefix = input.search ? `${escapeLike(input.search)}%` : '%';
      const rows = await db.execute<{ name: string; count: number }>(sql`
        select name::text as name, count(*)::int as count from gift_card_tag
        where environment_id = ${environment.id} and name::text ilike ${prefix}
        group by name order by count(*) desc, name limit 100`);
      return { items: rows.rows };
    }) satisfies OperationHandler<typeof giftCardTagList>,

    currencies: (async (_input, context) => {
      const environment = environmentOf(context);
      const rows = await db.execute<{ currency: string }>(sql`
        select distinct currency::text as currency from gift_card
        where environment_id = ${environment.id} order by currency`);
      return { items: rows.rows.map((row) => row.currency) };
    }) satisfies OperationHandler<typeof giftCardCurrencies>,

    liability: (async (input, context) => {
      const environment = environmentOf(context);
      const asOf = input.as_of ? new Date(input.as_of) : new Date();
      const idleSince = new Date(asOf);
      idleSince.setUTCMonth(idleSince.getUTCMonth() - 24);
      const filters = [
        input.currency === undefined ? sql`` : sql`and c.currency = ${input.currency}`,
        input.is_promotional === undefined
          ? sql``
          : sql`and c.is_promotional = ${input.is_promotional}`,
        input.source === undefined ? sql`` : sql`and c.source = ${input.source}`,
      ];
      const rows = await db.execute<{
        currency: string;
        is_promotional: boolean;
        source: GiftCard['source'];
        issue_month: string;
        cards_count: number;
        issued: string;
        redeemed: string;
        expired: string;
        outstanding: string;
        breakage: string;
      }>(sql`
        with card as (
          select c.id, c.currency::text as currency, c.is_promotional, c.source,
            to_char(c.created_at at time zone 'UTC', 'YYYY-MM') as issue_month,
            coalesce(sum(e.balance_delta_amount) filter (where e.type in ('issued', 'bought')), 0) as issued,
            -coalesce(sum(e.balance_delta_amount)
              filter (where e.type in ('used_in_order', 'refunded_in_order')), 0) as redeemed,
            -coalesce(sum(e.balance_delta_amount) filter (where e.type = 'expired'), 0)
              - coalesce(sum(e.balance_delta_amount)
                filter (where e.type = 'reversed' and e.reason = 'expiry_extended'), 0) as expired,
            coalesce(sum(e.balance_delta_amount), 0) as outstanding,
            max(e.occurred_at) as last_activity
          from gift_card c
          left join gift_card_event e on e.gift_card_id = c.id and e.occurred_at <= ${asOf}
          where c.environment_id = ${environment.id} and c.created_at <= ${asOf}
            ${filters[0]} ${filters[1]} ${filters[2]}
          group by c.id
        )
        select currency, is_promotional, source, issue_month, count(*)::int as cards_count,
          sum(issued)::text as issued, sum(redeemed)::text as redeemed,
          sum(expired)::text as expired, sum(outstanding)::text as outstanding,
          coalesce(sum(outstanding) filter (where last_activity is null or last_activity < ${idleSince}), 0)::text as breakage
        from card group by currency, is_promotional, source, issue_month
        order by currency, is_promotional, source, issue_month`);
      const fmt = (value: string) => numeric(units(value) ?? 0n);
      return {
        as_of: asOf.toISOString(),
        rows: rows.rows.map((row) => ({
          currency: row.currency,
          is_promotional: row.is_promotional,
          source: row.source,
          issue_month: row.issue_month,
          cards_count: row.cards_count,
          issued_amount: fmt(row.issued),
          redeemed_amount: fmt(row.redeemed),
          expired_amount: fmt(row.expired),
          outstanding_amount: fmt(row.outstanding),
          estimated_breakage: fmt(row.breakage),
        })),
      };
    }) satisfies OperationHandler<typeof giftCardLiabilityReport>,

    checkBalance: (async (input, context) => {
      const started = Date.now();
      const settle = async () => {
        const wait = started + deps.balanceCheckFloorMs - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      };
      const environment = environmentOf(context);
      const settings = await loadSettings(environment.id);
      const keys = { ip: context.request.ip, customerId: context.customer?.customerId ?? null };
      const ipLimit = settings.balance_check_rate_limit_per_ip_per_hour;
      if (await attemptsBlocked(deps, environment.id, keys, ipLimit)) {
        await settle();
        throw discountError('GIFT_CARD_RATE_LIMITED', 'code');
      }
      const at = now();
      const card = await findCardByCode(
        deps.giftCardKeys,
        environment.id,
        input.code,
        settings.gift_card_code_prefix,
        { lock: true },
      );
      const ok =
        card !== undefined &&
        !(card.locked_until !== null && card.locked_until > at) &&
        (await verifyCardPin(deps, context, card, input.pin, at));
      if (card === undefined || !ok) {
        await recordFailedAttempt(deps, environment.id, keys, ipLimit);
        await settle();
        throw new CommittedFailure(discountError('GIFT_CARD_INVALID', 'code'));
      }
      await settle();
      return {
        balance: { amount: card.current_balance_amount, currency: card.currency },
        expires_at: iso(card.expires_at),
        status:
          card.status === 'active' && !isExpired(card, at)
            ? ('active' as const)
            : ('inactive' as const),
      };
    }) satisfies OperationHandler<typeof storefrontGiftCardCheckBalance>,
  };
}
