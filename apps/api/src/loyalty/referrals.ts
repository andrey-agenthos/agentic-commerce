import { createHash, randomInt } from 'node:crypto';
import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  loyaltyError,
  orderList,
  resolveList,
  storeCreditCredit,
  voucherCodeUpdate,
  voucherGet,
  voucherIssuePersonalCode,
  type Operation,
  type Order,
  type Referral,
  type ReferralCode,
  type ReferralProgram,
  type ReferralReward,
  type referralApprove,
  type referralCodeDisable,
  type referralCodeList,
  type referralCodeRegenerate,
  type referralCodeSetVanity,
  type referralCreateManual,
  type referralGet,
  type referralList,
  type referralProgramActivate,
  type referralProgramCreate,
  type referralProgramGet,
  type referralProgramPause,
  type referralProgramUpdate,
  type referralReject,
  type storefrontReferralApplyCode,
  type storefrontReferralInviteSend,
  type storefrontReferralMe,
  type storefrontReferralTrackClick,
  type storefrontReferralValidateCode,
} from '@commerce/contracts';
import { and, db, eq, inArray, newId, schema, sql } from '@commerce/db';
import type { z } from 'zod';
import { emit, environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import { jobContext } from '../checkout/auto-complete.js';
import type { SignupReferrals } from '../customers/ports.js';
import { voucherCodeExists, voucherCodeUnused } from '../discounts/referral-links.js';
import type { OperationContext, OperationHandler, OperationHandlers } from '../gateway/handlers.js';
import { parseInput } from '../gateway/invoke.js';
import { buildPage, keysetWhere, orderBy, type SortColumns } from '../lists/index.js';
import { recentDeliveryAddresses } from '../orders/referral-links.js';
import { creditPoints, lle } from './points.js';
import type { ComparableAddress, LoyaltyCustomer, LoyaltyDependencies } from './ports.js';
import { moneyLines } from './purchase-rules.js';
import { localeOf, localizedOne } from './texts.js';
import { evaluateUpgrade } from './tiers.js';

// F20.11: referrals (§5.11–§5.13, §7.5, §8.11, §8.12). A shopper gets a code; a friend uses it when
// registering or after and gets the welcome reward at once; the friend's first paid order (at
// least the minimum) qualifies the referral after the return window, and the referrer is rewarded
// by the points job, within the referrer cap. The fraud score knows the e-mail signals, velocity,
// the delivery address and payment with gift cards only; F13 issues codes and store credit through
// its own operations.

type Environment = { id: string; organization_id: string; store_id: string; type: string };
type LoyaltyProgramRow = schema.LoyaltyProgramRow;
type ProgramRow = schema.ReferralProgramRow;
type CodeRow = schema.ReferralCodeRow;
type ReferralRow = schema.ReferralRow;
type RewardConfig = schema.ReferralRewardConfig;
type Signal = schema.ReferralFraudSignal;
type Handler = (input: unknown, context: OperationContext) => Promise<unknown>;

const DAY_MS = 86_400_000;
const SYSTEM = { type: 'system', id: null } as const;
const rfp = (id: string) => encodePublicId('rfp', id);
const rfc = (id: string) => encodePublicId('rfc', id);
const rfl = (id: string) => encodePublicId('rfl', id);
const cus = (id: string) => encodePublicId('cus', id);
const ord = (id: string) => encodePublicId('ord', id);
const lmb = (id: string) => encodePublicId('lmb', id);
const iso = (value: Date | null) => (value === null ? null : value.toISOString());
const LIVE: readonly ReferralRow['status'][] = ['pending', 'awaiting_qualification', 'on_hold'];
const REFERRAL_SORT: SortColumns = {
  id: sql`r.id`,
  created_at: sql`r.created_at`,
  fraud_score: sql`r.fraud_score`,
};
const CODE_SORT: SortColumns = { id: sql`c.id`, created_at: sql`c.created_at` };
/** Crockford base32 without I, L, O and U (BR-F20-68). */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RESERVED = new Set(['ADMIN', 'TEST']);
/** A message with a link or a domain could make the store's e-mail a phishing tool. */
const LINK = /https?:|www\.|\w\.[a-z]{2,}(\/|\b)/iu;
const INVITES_PER_DAY = 10;
const INVITES_PER_30_DAYS = 50;
/** Orders of the referrer the friend's delivery address is compared with (§8.11): 24 months. */
const ADDRESS_LOOKBACK_DAYS = 730;
/** A short list of throwaway e-mail domains (§8.11 `disposable_email`). */
const DISPOSABLE = new Set([
  'mailinator.com',
  'guerrillamail.com',
  'sharklasers.com',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'yopmail.com',
  'trashmail.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
]);

/** §5.11.2 defaults. */
export const DEFAULT_FRAUD_SETTINGS: schema.ReferralFraudSettings = {
  block_disposable_email: true,
  normalize_email: true,
  checks: {
    same_address: true,
    same_payment_fingerprint: true,
    same_device: true,
    same_ip: true,
    velocity: true,
  },
  velocity: { max_referrals_per_referrer_per_day: 10 },
  weights: {
    same_address: 40,
    same_payment_fingerprint: 60,
    same_device: 40,
    same_ip: 20,
    disposable_email: 30,
    velocity: 20,
    gift_card_only_payment: 10,
    referee_email_similar: 25,
  },
  hold_threshold: 40,
  reject_threshold: 80,
  auto_reject: false,
};

/** §8.11 norm_email: lowercase, no `+tag`; Gmail also without dots. */
export function normalizeEmail(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at < 0) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  const plus = local.indexOf('+');
  if (plus >= 0) local = local.slice(0, plus);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replaceAll('.', '');
  return `${local}@${domain}`;
}

const emailHash = (email: string) =>
  createHash('sha256').update(normalizeEmail(email)).digest('hex');

const squash = (value: string | null | undefined) =>
  (value ?? '')
    .normalize('NFD')
    .replaceAll(/\p{M}/gu, '')
    .toLowerCase()
    .replaceAll('đ', 'd')
    .replaceAll(/[^\p{L}\p{N}]/gu, '');

/** §8.11 address_hash input: street, postal code and country; null without a street. */
export function addressKey(address: ComparableAddress | null | undefined): string | null {
  const street = squash(`${address?.street_address_1 ?? ''}${address?.street_address_2 ?? ''}`);
  if (street === '') return null;
  return [street, squash(address?.postal_code), squash(address?.country)].join('|');
}

function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email.slice(0, 1)}***${email.slice(at)}`;
}

function levenshtein(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0] ?? 0;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j] ?? 0;
      row[j] = Math.min(
        (row[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = current;
    }
  }
  return row[b.length] ?? 0;
}

function generateCode(program: ProgramRow): string {
  let random = '';
  for (let i = 0; i < program.code_length; i += 1)
    random += ALPHABET.charAt(randomInt(ALPHABET.length));
  return `${program.code_prefix ?? ''}${random}`;
}

function periodStart(period: ProgramRow['cap_period'], now: Date): Date | null {
  switch (period) {
    case 'month':
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    case 'year':
      return new Date(Date.UTC(now.getUTCFullYear(), 0, 1));
    case 'lifetime':
    case null:
      return null;
  }
}

export function presentProgram(row: ProgramRow): ReferralProgram {
  return {
    id: rfp(row.id),
    loyalty_program_id: row.loyalty_program_id
      ? encodePublicId('lpg', row.loyalty_program_id)
      : null,
    status: row.status,
    referrer_reward: row.referrer_reward,
    referee_reward: row.referee_reward,
    referee_reward_timing: row.referee_reward_timing,
    min_order_by_currency: row.min_order_by_currency ?? null,
    require_return_window_passed: row.require_return_window_passed,
    qualification_window_days: row.qualification_window_days,
    new_customers_only: row.new_customers_only,
    max_rewards_per_referrer: row.max_rewards_per_referrer,
    cap_period: row.cap_period ?? null,
    fraud_settings: row.fraud_settings,
    code_prefix: row.code_prefix,
    code_length: row.code_length,
    share_url_template: row.share_url_template,
    share_message: row.share_message,
    allow_invites_by_email: row.allow_invites_by_email,
    terms_url: row.terms_url,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

type People = Map<string, LoyaltyCustomer>;

const personOf = (people: People | null, id: string | null) => {
  const found = id ? people?.get(id) : undefined;
  return found
    ? { first_name: found.first_name, last_name: found.last_name, email: found.email }
    : null;
};

const creditOf = (amount: string | null, currency: string | null) =>
  amount && currency ? { amount: Number(amount).toFixed(2), currency } : null;

function presentReferral(row: ReferralRow, code: string, people: People | null): Referral {
  return {
    id: rfl(row.id),
    code,
    referrer_customer_id: cus(row.referrer_customer_id),
    referee_customer_id: row.referee_customer_id ? cus(row.referee_customer_id) : null,
    referrer: personOf(people, row.referrer_customer_id),
    referee: personOf(people, row.referee_customer_id),
    referee_email: row.referee_email,
    source: row.source,
    status: row.status,
    qualifying_order_id: row.qualifying_order_id ? ord(row.qualifying_order_id) : null,
    qualifies_at: iso(row.qualifies_at),
    qualified_at: iso(row.qualified_at),
    rewarded_at: iso(row.rewarded_at),
    rejected_at: iso(row.rejected_at),
    expires_at: row.expires_at.toISOString(),
    fraud_score: row.fraud_score,
    fraud_signals: row.fraud_signals,
    review_decision: row.review_decision ?? null,
    review_note: row.review_note,
    rejected_reason: row.rejected_reason ?? null,
    referrer_reward: row.referrer_reward_snapshot,
    referee_reward: row.referee_reward_snapshot,
    referee_reward_issued_at: iso(row.referee_reward_issued_at),
    referee_voucher_code_id: row.referee_voucher_code_id
      ? encodePublicId('vcc', row.referee_voucher_code_id)
      : null,
    referrer_store_credit: creditOf(row.referrer_store_credit_amount, row.store_credit_currency),
    referee_store_credit: creditOf(row.referee_store_credit_amount, row.store_credit_currency),
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

function presentCode(row: CodeRow, people: People | null): ReferralCode {
  return {
    id: rfc(row.id),
    customer_id: cus(row.customer_id),
    customer: personOf(people, row.customer_id),
    code: row.code,
    is_vanity: row.is_vanity,
    status: row.status,
    click_count: row.click_count,
    signup_count: row.signup_count,
    qualified_count: row.qualified_count,
    rewarded_count: row.rewarded_count,
    last_click_at: iso(row.last_click_at),
    created_at: row.created_at.toISOString(),
  };
}

/** What a reward gives, in the currency of the channel. */
function rewardSummary(reward: RewardConfig, currency: string | null) {
  const amount =
    reward.type === 'store_credit' && currency && reward.amount_by_currency[currency]
      ? { amount: reward.amount_by_currency[currency], currency }
      : null;
  return {
    type: reward.type,
    points: reward.type === 'points' ? reward.points : null,
    amount,
    validity_days: reward.type === 'voucher' ? reward.validity_days : null,
  };
}

async function programOf(): Promise<ProgramRow | undefined> {
  const [row] = await db
    .select()
    .from(schema.referralProgram)
    .where(sql`${schema.referralProgram.status} <> 'archived'`)
    .limit(1);
  return row;
}

async function codesById(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: schema.referralCode.id, code: schema.referralCode.code })
    .from(schema.referralCode)
    .where(inArray(schema.referralCode.id, [...ids]));
  return new Map(rows.map((row) => [row.id, row.code]));
}

async function loyaltyProgram(): Promise<LoyaltyProgramRow | undefined> {
  const [row] = await db.select().from(schema.loyaltyProgram).limit(1);
  return row;
}

/** Runs another module's operation as the loyalty module (§9.5 service call). */
async function service<O extends Operation>(
  handlers: OperationHandlers,
  operation: O,
  input: z.input<O['input']>,
  context: OperationContext,
): Promise<z.output<O['output']>> {
  const handler = handlers.get(operation.name) as Handler | undefined;
  if (!handler) throw loyaltyError('LOYALTY_REWARD_ISSUE_FAILED');
  const permissions = new Set([...context.principal.permissions, ...operation.permissions]);
  if (operation.name === storeCreditCredit.name) permissions.add('store_credit:approve');
  const call = {
    ...context,
    operation: operation.name,
    principal: { ...context.principal, permissions },
  } as OperationContext;
  return (await handler(parseInput(operation.input, input), call)) as z.output<O['output']>;
}

type Party = 'referrer' | 'referee';
type Issued = {
  ledgerEntryId?: string | null;
  voucherCodeId?: string | null;
  voucherCode?: string | null;
  storeCredit?: { amount: string; currency: string } | null;
};

/** Gives one party its reward (§8.12 issue_rewards); idempotent by `referral:{id}:{party}`. */
async function issueReward(
  handlers: OperationHandlers,
  context: OperationContext,
  row: ReferralRow,
  party: Party,
  reward: RewardConfig,
  customerId: string,
  currency: string | null,
  now: Date,
): Promise<Issued> {
  const key = `referral:${row.id}:${party}`;
  let issued: Issued;
  if (reward.type === 'points') {
    const program = await loyaltyProgram();
    if (!program || program.status !== 'active') return {};
    let [member] = await db
      .select()
      .from(schema.loyaltyMember)
      .where(eq(schema.loyaltyMember.customer_id, customerId))
      .limit(1);
    if (!member) {
      // BR-F20-60: a referrer rewarded with points becomes a member.
      [member] = await db
        .insert(schema.loyaltyMember)
        .values({
          id: newId(),
          program_id: program.id,
          customer_id: customerId,
          enrollment_source: 'referral',
          created_by_type: 'system',
        })
        .onConflictDoNothing()
        .returning();
      if (member) {
        await emit(context, 'loyalty.member.enrolled', member.id, {
          member_id: lmb(member.id),
          customer_id: cus(customerId),
          status: member.status,
          enrollment_source: member.enrollment_source,
          reason: null,
        });
      }
    }
    if (!member || member.status !== 'active') return {};
    const movement = await creditPoints({
      program,
      memberId: member.id,
      points: reward.points,
      status: 'available',
      availableAt: null,
      entryType: 'earn',
      sourceType: 'referral',
      sourceId: row.id,
      ruleType: 'referral',
      key,
      actor: SYSTEM,
      countsAsActivity: true,
    });
    issued = { ledgerEntryId: movement.entry.id };
    if (movement.created) {
      await emit(context, 'loyalty.points_earned', member.id, {
        member_id: lmb(member.id),
        customer_id: cus(customerId),
        ledger_entry_id: lle(movement.entry.id),
        points: reward.points,
        status: 'available',
        earn_rule_id: null,
        rule_type: 'referral',
        source_type: 'referral',
        source_id: rfl(row.id),
        order_id: null,
        available_at: null,
        expires_at: null,
        breakdown_summary: null,
        balance_after: {
          available: movement.member.balance_available,
          pending: movement.member.balance_pending,
        },
      });
      await evaluateUpgrade(context, program, member.id, now);
    }
  } else if (reward.type === 'voucher') {
    const code = await service(
      handlers,
      voucherIssuePersonalCode,
      {
        id: reward.voucher_template_id,
        customer_id: cus(customerId),
        issue_reference: `rfl:${rfl(row.id)}:${party}`,
        overrides: { validity_days: reward.validity_days, max_uses: 1, prefix: 'REF' },
      },
      context,
    );
    issued = {
      voucherCodeId: decodePublicId('vcc', code.voucher_code_id) ?? null,
      voucherCode: code.code,
    };
  } else if (reward.type === 'store_credit') {
    const amount = currency ? reward.amount_by_currency[currency] : undefined;
    if (!currency || !amount) return {};
    await service(
      handlers,
      storeCreditCredit,
      {
        customer_id: cus(customerId),
        currency,
        amount,
        source: 'promotion',
        idempotency_key: key,
      },
      context,
    );
    issued = { storeCredit: { amount, currency } };
  } else {
    return {};
  }
  await emit(context, 'referral.rewarded', row.id, {
    referral_id: rfl(row.id),
    party,
    customer_id: cus(customerId),
    reward_type: reward.type,
    points: reward.type === 'points' ? reward.points : null,
    voucher_code_id: issued.voucherCodeId ? encodePublicId('vcc', issued.voucherCodeId) : null,
    voucher_code: issued.voucherCode ?? null,
    store_credit_amount: issued.storeCredit ?? null,
  });
  return issued;
}

function issuedColumns(party: Party, issued: Issued): Partial<ReferralRow> {
  if (party === 'referrer') {
    return {
      ...(issued.ledgerEntryId ? { referrer_ledger_entry_id: issued.ledgerEntryId } : {}),
      ...(issued.voucherCodeId ? { referrer_voucher_code_id: issued.voucherCodeId } : {}),
      ...(issued.voucherCode ? { referrer_voucher_code: issued.voucherCode } : {}),
      ...(issued.storeCredit
        ? {
            referrer_store_credit_amount: issued.storeCredit.amount,
            store_credit_currency: issued.storeCredit.currency,
          }
        : {}),
    };
  }
  return {
    ...(issued.ledgerEntryId ? { referee_ledger_entry_id: issued.ledgerEntryId } : {}),
    ...(issued.voucherCodeId ? { referee_voucher_code_id: issued.voucherCodeId } : {}),
    ...(issued.voucherCode ? { referee_voucher_code: issued.voucherCode } : {}),
    ...(issued.storeCredit
      ? {
          referee_store_credit_amount: issued.storeCredit.amount,
          store_credit_currency: issued.storeCredit.currency,
        }
      : {}),
  };
}

/** §8.11: whether the friend's order goes to an address of the referrer. */
async function sameAddress(
  environmentId: string,
  referrerId: string,
  order: Order,
  now: Date,
): Promise<boolean> {
  const key = addressKey(order.shipping_address);
  if (key === null) return false;
  const saved = (await customers?.addresses(environmentId, referrerId)) ?? [];
  if (saved.some((address) => addressKey(address) === key)) return true;
  const since = new Date(now.getTime() - ADDRESS_LOOKBACK_DAYS * DAY_MS);
  const used = await recentDeliveryAddresses(referrerId, since);
  return used.some((address) => addressKey(address) === key);
}

/** §8.11: gift cards and store credit paid the whole order. */
function paidWithCreditOnly(order: Order): boolean {
  const minor = (value: string) => Math.round(Number(value) * 100);
  const total = minor(order.totals.total.gross);
  const tender = minor(order.payment.gift_card_tender) + minor(order.payment.store_credit_tender);
  return total > 0 && tender >= total;
}

/**
 * §8.11 fraud score: the e-mail signals and velocity, and with the friend's first order also the
 * delivery address and payment with gift cards only.
 */
async function fraudScore(
  program: ProgramRow,
  referrer: { id: string; email: string },
  refereeEmail: string | null,
  now: Date,
  first?: { order: Order; environmentId: string },
): Promise<{ score: number; signals: Signal[] }> {
  const settings = program.fraud_settings;
  const weight = (signal: string) => settings.weights[signal] ?? 0;
  const signals: Signal[] = [];
  const add = (signal: string, detail: string | null = null) => {
    if (weight(signal) > 0) signals.push({ signal, weight: weight(signal), detail });
  };
  if (refereeEmail) {
    const domain = refereeEmail.toLowerCase().split('@')[1] ?? '';
    if (settings.block_disposable_email && DISPOSABLE.has(domain)) add('disposable_email', domain);
    const [a, aDomain] = normalizeEmail(referrer.email).split('@');
    const [b, bDomain] = normalizeEmail(refereeEmail).split('@');
    if (a && b && aDomain === bDomain && levenshtein(a, b) <= 2) add('referee_email_similar');
  }
  if (settings.checks['velocity'] !== false) {
    const [recent] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.referral)
      .where(
        and(
          eq(schema.referral.referrer_customer_id, referrer.id),
          sql`${schema.referral.created_at} > ${new Date(now.getTime() - DAY_MS)}`,
        ),
      );
    if ((recent?.n ?? 0) >= settings.velocity.max_referrals_per_referrer_per_day) add('velocity');
  }
  if (first) {
    if (
      weight('same_address') > 0 &&
      settings.checks['same_address'] !== false &&
      (await sameAddress(first.environmentId, referrer.id, first.order, now))
    ) {
      add('same_address');
    }
    if (settings.checks['gift_card_only_payment'] !== false && paidWithCreditOnly(first.order)) {
      add('gift_card_only_payment');
    }
  }
  const score = Math.min(
    100,
    signals.reduce((sum, signal) => sum + signal.weight, 0),
  );
  return { score, signals };
}

async function setStatus(
  context: OperationContext,
  row: ReferralRow,
  changes: Partial<ReferralRow> & { status: ReferralRow['status'] },
  now: Date,
): Promise<ReferralRow> {
  const [updated] = await db
    .update(schema.referral)
    .set({
      ...changes,
      ...(changes.status === 'rejected' ? { rejected_at: now } : {}),
      ...(changes.status === 'qualified' ? { qualified_at: now } : {}),
      ...(changes.status === 'rewarded' ? { rewarded_at: now } : {}),
      version: row.version + 1,
      updated_at: now,
      updated_by_type: context.principal.actor.type,
      updated_by_id: context.principal.actor.id,
    })
    .where(eq(schema.referral.id, row.id))
    .returning();
  if (!updated) throw notFound('id');
  if (changes.status === 'rejected') {
    await emit(context, 'referral.rejected', row.id, {
      referral_id: rfl(row.id),
      referrer_customer_id: cus(row.referrer_customer_id),
      referee_customer_id: row.referee_customer_id ? cus(row.referee_customer_id) : null,
      reason: updated.rejected_reason ?? 'manual',
      fraud_score: updated.fraud_score,
      fraud_signals: updated.fraud_signals,
    });
  } else if (changes.status === 'on_hold') {
    await emit(context, 'referral.on_hold', row.id, {
      referral_id: rfl(row.id),
      fraud_score: updated.fraud_score,
      fraud_signals: updated.fraud_signals,
    });
  } else if (changes.status === 'expired') {
    await emit(context, 'referral.expired', row.id, { referral_id: rfl(row.id) });
  }
  return updated;
}

async function bumpCode(codeId: string, column: 'qualified_count' | 'rewarded_count') {
  await db
    .update(schema.referralCode)
    .set({ [column]: sql`${schema.referralCode[column]} + 1` })
    .where(eq(schema.referralCode.id, codeId));
}

/**
 * §8.12 qualified → rewarded: the referrer cap first (BR-F20-66: over it the referral is rejected
 * and the friend keeps their reward), then the rewards of the referrer (and of the friend when
 * they get theirs on qualification).
 */
async function qualifyAndReward(
  handlers: OperationHandlers,
  context: OperationContext,
  program: ProgramRow,
  row: ReferralRow,
  currency: string | null,
  now: Date,
): Promise<ReferralRow> {
  if (program.max_rewards_per_referrer !== null) {
    const since = periodStart(program.cap_period ?? 'lifetime', now);
    const [counted] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.referral)
      .where(
        and(
          eq(schema.referral.referrer_customer_id, row.referrer_customer_id),
          eq(schema.referral.status, 'rewarded'),
          since ? sql`${schema.referral.rewarded_at} >= ${since}` : undefined,
        ),
      );
    if ((counted?.n ?? 0) >= program.max_rewards_per_referrer) {
      return setStatus(context, row, { status: 'rejected', rejected_reason: 'cap_reached' }, now);
    }
  }
  const qualified = await setStatus(context, row, { status: 'qualified' }, now);
  await emit(context, 'referral.qualified', row.id, {
    referral_id: rfl(row.id),
    referrer_customer_id: cus(row.referrer_customer_id),
    referee_customer_id: row.referee_customer_id ? cus(row.referee_customer_id) : null,
    order_id: row.qualifying_order_id ? ord(row.qualifying_order_id) : null,
  });
  await bumpCode(row.referral_code_id, 'qualified_count');
  const referrer = await issueReward(
    handlers,
    context,
    qualified,
    'referrer',
    qualified.referrer_reward_snapshot ?? { type: 'none' },
    qualified.referrer_customer_id,
    currency,
    now,
  );
  let changes: Partial<ReferralRow> = issuedColumns('referrer', referrer);
  if (
    qualified.referee_reward_issued_at === null &&
    qualified.referee_customer_id &&
    program.referee_reward_timing === 'on_qualification'
  ) {
    const referee = await issueReward(
      handlers,
      context,
      qualified,
      'referee',
      qualified.referee_reward_snapshot ?? { type: 'none' },
      qualified.referee_customer_id,
      currency,
      now,
    );
    changes = { ...changes, ...issuedColumns('referee', referee), referee_reward_issued_at: now };
  }
  const rewarded = await setStatus(context, qualified, { ...changes, status: 'rewarded' }, now);
  await bumpCode(row.referral_code_id, 'rewarded_count');
  return rewarded;
}

/** Merchandise of an order, net after discounts (§5.11 `min_order_by_currency`), in minor units. */
function merchandiseMinor(order: Order): number {
  return moneyLines(order.lines)
    .filter((line) => !line.is_gift_card)
    .reduce((sum, line) => sum + Math.round(Number(line.total_price.net) * 100), 0);
}

/**
 * §8.12 order steps of a referral, from the loyalty order work (inside its transaction):
 * `paid` checks the friend's first order, `delivered` starts the return window, `cancelled` and
 * a full refund reject.
 */
export async function referralOrderWork(
  handlers: OperationHandlers,
  context: OperationContext,
  kind: string,
  occurredAt: Date,
  order: Order,
  returnWindowDays: number,
  now: Date,
): Promise<void> {
  const program = await programOf();
  if (!program) return;
  const orderId = decodePublicId('ord', order.id);
  if (!orderId) return;
  if (kind === 'paid') {
    const customerId = order.customer?.id ? decodePublicId('cus', order.customer.id) : undefined;
    const email = order.customer?.email ?? order.customer_email;
    const [row] = await db
      .select()
      .from(schema.referral)
      .where(
        and(
          eq(schema.referral.status, 'pending'),
          customerId
            ? eq(schema.referral.referee_customer_id, customerId)
            : email
              ? eq(schema.referral.referee_email_normalized, normalizeEmail(email))
              : sql`false`,
        ),
      )
      .limit(1)
      .for('update');
    if (!row) return;
    const placed = new Date(order.placed_at ?? order.created_at);
    if (customerId) {
      const earlier = await service(
        handlers,
        orderList,
        {
          first: 5,
          filter: JSON.stringify({
            and: [
              { customer_id: { eq: cus(customerId) } },
              { placed_at: { lt: placed.toISOString() } },
            ],
          }),
        },
        context,
      );
      if (earlier.items.some((item) => item.id !== order.id && item.status !== 'cancelled')) {
        await setStatus(
          context,
          row,
          { status: 'rejected', rejected_reason: 'existing_customer' },
          now,
        );
        return;
      }
    }
    if (placed > row.expires_at) {
      await setStatus(context, row, { status: 'expired' }, now);
      return;
    }
    const minimum = program.min_order_by_currency?.[order.currency];
    if (minimum && merchandiseMinor(order) < Math.round(Number(minimum) * 100)) {
      await setStatus(context, row, { status: 'rejected', rejected_reason: 'below_minimum' }, now);
      return;
    }
    const found = await customerEmail(row.referrer_customer_id, context);
    const { score, signals } = found
      ? await fraudScore(
          program,
          { id: row.referrer_customer_id, email: found },
          email ?? row.referee_email,
          now,
          { order, environmentId: environmentOf(context).id },
        )
      : { score: row.fraud_score, signals: row.fraud_signals };
    const settings = program.fraud_settings;
    const base = {
      qualifying_order_id: orderId,
      order_currency: order.currency,
      qualifies_at: program.require_return_window_passed ? null : now,
      fraud_score: score,
      fraud_signals: signals,
    };
    if (score >= settings.reject_threshold && settings.auto_reject) {
      await setStatus(context, row, { ...base, status: 'rejected', rejected_reason: 'fraud' }, now);
    } else if (score >= settings.hold_threshold && row.review_decision !== 'approved') {
      await setStatus(context, row, { ...base, status: 'on_hold' }, now);
    } else {
      await setStatus(context, row, { ...base, status: 'awaiting_qualification' }, now);
    }
    return;
  }
  const [row] = await db
    .select()
    .from(schema.referral)
    .where(
      and(
        eq(schema.referral.qualifying_order_id, orderId),
        inArray(schema.referral.status, ['awaiting_qualification', 'on_hold']),
      ),
    )
    .limit(1)
    .for('update');
  if (!row) return;
  if (kind === 'delivered' || kind === 'fulfilled') {
    if (row.qualifies_at !== null && kind === 'fulfilled') return;
    if (!program.require_return_window_passed) return;
    await db
      .update(schema.referral)
      .set({
        qualifies_at: new Date(occurredAt.getTime() + returnWindowDays * DAY_MS),
        updated_at: now,
      })
      .where(eq(schema.referral.id, row.id));
    return;
  }
  if (kind === 'cancelled') {
    await setStatus(context, row, { status: 'rejected', rejected_reason: 'order_cancelled' }, now);
    return;
  }
  // §8.12: refunded down to nothing, or below the minimum.
  const remaining = moneyLines(order.lines)
    .filter((line) => !line.is_gift_card && line.quantity > line.quantity_cancelled)
    .reduce(
      (sum, line) =>
        sum +
        Math.round(
          (Math.round(Number(line.total_price.net) * 100) *
            Math.max(0, line.quantity - line.quantity_cancelled - line.quantity_refunded)) /
            (line.quantity - line.quantity_cancelled),
        ),
      0,
    );
  const minimum = program.min_order_by_currency?.[order.currency];
  const belowMinimum = minimum !== undefined && remaining < Math.round(Number(minimum) * 100);
  if ((kind === 'refunded' || kind === 'edited') && (remaining <= 0 || belowMinimum)) {
    await setStatus(context, row, { status: 'rejected', rejected_reason: 'order_refunded' }, now);
  }
}

let customers: LoyaltyDependencies['customers'] | undefined;

async function customerEmail(id: string, context: OperationContext): Promise<string | null> {
  if (!customers) return null;
  const found = await customers.find(environmentOf(context).id, [id]);
  return found.get(id)?.email ?? null;
}

/**
 * §8.12 job referral_qualify (with the points job): referrals past their return window qualify
 * and are rewarded; pending referrals past `expires_at` expire.
 */
export async function referralTick(
  handlers: OperationHandlers | undefined,
  environment: Environment,
  now: Date,
): Promise<number> {
  const program = await programOf();
  if (!program) return 0;
  const context = jobContext(environment);
  context.principal.permissions = new Set(['orders:read', 'channels:read']);
  const stale = await db
    .select()
    .from(schema.referral)
    .where(and(eq(schema.referral.status, 'pending'), sql`${schema.referral.expires_at} <= ${now}`))
    .limit(200);
  for (const row of stale) await setStatus(context, row, { status: 'expired' }, now);
  if (!handlers) return 0;
  const due = await db
    .select()
    .from(schema.referral)
    .where(
      and(
        eq(schema.referral.status, 'awaiting_qualification'),
        sql`${schema.referral.qualifies_at} <= ${now}`,
      ),
    )
    .limit(200);
  let rewarded = 0;
  for (const row of due) {
    try {
      // A savepoint per referral: when F13 refuses a reward, the referral waits for the next run.
      const done = await db.transaction(() =>
        qualifyAndReward(handlers, context, program, row, row.order_currency, now),
      );
      if (done.status === 'rewarded') rewarded += 1;
    } catch {
      continue;
    }
  }
  return rewarded;
}

export function referralHandlers(deps: LoyaltyDependencies, handlers: OperationHandlers) {
  customers = deps.customers;

  async function requireProgram(): Promise<ProgramRow> {
    const row = await programOf();
    if (!row) throw notFound('referral_program');
    return row;
  }

  async function activeProgram(): Promise<ProgramRow> {
    const row = await programOf();
    if (!row || row.status !== 'active') throw loyaltyError('REFERRAL_PROGRAM_INACTIVE');
    return row;
  }

  function shopper(context: OperationContext): string {
    const customerId = context.customer?.customerId;
    if (!customerId) throw new ApiError({ code: 'UNAUTHENTICATED' });
    return customerId;
  }

  async function channelCurrency(
    environmentId: string,
    ref: string,
  ): Promise<{
    id: string;
    currency: string | null;
  }> {
    const id = await deps.channels.resolve(environmentId, ref);
    if (!id) throw notFound('channel');
    const currencies = await deps.channels.currencies(environmentId, [id]);
    return { id, currency: currencies.get(id) ?? null };
  }

  /** §5.11.1: a reward that can be issued. */
  async function checkReward(
    field: string,
    reward: ReferralReward,
    context: OperationContext,
  ): Promise<void> {
    if (reward.type === 'voucher') {
      try {
        const found = await service(
          handlers,
          voucherGet,
          { id: reward.voucher_template_id },
          context,
        );
        // Personal codes come only from a running or scheduled voucher (F13 §8.9).
        if (found.status !== 'active' && found.status !== 'scheduled') {
          throw invalid(`${field}.voucher_template_id`, 'not_active');
        }
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          throw invalid(`${field}.voucher_template_id`, 'not_found');
        }
        throw error;
      }
    }
    if (reward.type === 'store_credit' && Object.keys(reward.amount_by_currency).length === 0) {
      throw invalid(`${field}.amount_by_currency`, 'required');
    }
  }

  async function findReferral(ref: string, lock = false): Promise<ReferralRow> {
    const id = decodePublicId('rfl', ref);
    if (!id) throw notFound('id');
    const query = db.select().from(schema.referral).where(eq(schema.referral.id, id)).limit(1);
    const [row] = lock ? await query.for('update') : await query;
    if (!row) throw notFound('id');
    return row;
  }

  /** Names and e-mails of `ids`; null without `customers:read`. */
  async function peopleOf(
    context: OperationContext,
    ids: readonly (string | null)[],
  ): Promise<People | null> {
    if (!context.principal.permissions.has('customers:read')) return null;
    const wanted = [...new Set(ids.filter((id) => id !== null))];
    return deps.customers.find(environmentOf(context).id, wanted);
  }

  async function present(row: ReferralRow, context: OperationContext): Promise<Referral> {
    const codes = await codesById([row.referral_code_id]);
    const people = await peopleOf(context, [row.referrer_customer_id, row.referee_customer_id]);
    return presentReferral(row, codes.get(row.referral_code_id) ?? '', people);
  }

  const presentOneCode = async (row: CodeRow, context: OperationContext) =>
    presentCode(row, await peopleOf(context, [row.customer_id]));

  /** BR-F20-60 / BR-F20-68: the active code of a customer, created when missing. */
  async function codeOf(program: ProgramRow, customerId: string, fresh = false): Promise<CodeRow> {
    if (!fresh) {
      const [existing] = await db
        .select()
        .from(schema.referralCode)
        .where(
          and(
            eq(schema.referralCode.referral_program_id, program.id),
            eq(schema.referralCode.customer_id, customerId),
            eq(schema.referralCode.status, 'active'),
            eq(schema.referralCode.is_vanity, false),
          ),
        )
        .limit(1);
      if (existing) return existing;
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = generateCode(program);
      if (RESERVED.has(code) || (await voucherCodeExists(code))) continue;
      const [row] = await db
        .insert(schema.referralCode)
        .values({
          id: newId(),
          referral_program_id: program.id,
          customer_id: customerId,
          code,
          created_by_type: 'system',
        })
        .onConflictDoNothing()
        .returning();
      if (row) return row;
      // A concurrent first call created the customer's code: answer it.
      const [raced] = await db
        .select()
        .from(schema.referralCode)
        .where(
          and(
            eq(schema.referralCode.referral_program_id, program.id),
            eq(schema.referralCode.customer_id, customerId),
            eq(schema.referralCode.status, 'active'),
            eq(schema.referralCode.is_vanity, false),
          ),
        )
        .limit(1);
      if (raced) return raced;
    }
    throw new ApiError({ code: 'CONFLICT', field: 'code' });
  }

  async function findActiveCode(program: ProgramRow, code: string): Promise<CodeRow | undefined> {
    const [row] = await db
      .select()
      .from(schema.referralCode)
      .where(
        and(
          eq(schema.referralCode.referral_program_id, program.id),
          sql`${schema.referralCode.code} = ${code.trim()}::citext`,
          eq(schema.referralCode.status, 'active'),
        ),
      )
      .limit(1);
    return row;
  }

  /** The code a customer shares: their readable one, else the random one (created when missing). */
  async function sharedCode(program: ProgramRow, customerId: string): Promise<CodeRow> {
    const [vanity] = await db
      .select()
      .from(schema.referralCode)
      .where(
        and(
          eq(schema.referralCode.referral_program_id, program.id),
          eq(schema.referralCode.customer_id, customerId),
          eq(schema.referralCode.status, 'active'),
          eq(schema.referralCode.is_vanity, true),
        ),
      )
      .limit(1);
    return vanity ?? codeOf(program, customerId);
  }

  async function shareUrlOf(program: ProgramRow, channelId: string, code: string) {
    const base = (await deps.channels.storefrontUrl(channelId)) ?? '';
    return program.share_url_template
      .replaceAll('{storefront_url}', base.replace(/\/$/, ''))
      .replaceAll('{code}', encodeURIComponent(code));
  }

  /** A registered, active customer by public id (BR-F20-60). */
  async function registeredCustomer(
    ref: string,
    field: string,
    context: OperationContext,
  ): Promise<string> {
    const id = decodePublicId('cus', ref);
    const found = id ? await deps.customers.find(environmentOf(context).id, [id]) : undefined;
    const customer = id ? found?.get(id) : undefined;
    if (!customer) throw notFound(field);
    if (customer.is_guest_profile || customer.status !== 'active') {
      throw invalid(field, 'not_registered');
    }
    return customer.id;
  }

  /** §9.6: invitations left to a customer today (24 hours) and in 30 days. */
  async function invitesLeft(customerId: string, now: Date): Promise<number> {
    const t = schema.referralInvitation;
    const [sent] = await db
      .select({
        day: sql<number>`count(*) filter (where ${t.created_at} > ${new Date(now.getTime() - DAY_MS)})::int`,
        month: sql<number>`count(*)::int`,
      })
      .from(t)
      .where(
        and(
          eq(t.customer_id, customerId),
          sql`${t.created_at} > ${new Date(now.getTime() - 30 * DAY_MS)}`,
        ),
      );
    return Math.max(
      0,
      Math.min(INVITES_PER_DAY - (sent?.day ?? 0), INVITES_PER_30_DAYS - (sent?.month ?? 0)),
    );
  }

  /** BR-F20-61: a friend uses a code. */
  async function applyCode(
    context: OperationContext,
    input: {
      code: string;
      refereeId: string;
      currency: string | null;
      source: ReferralRow['source'];
    },
  ): Promise<ReferralRow> {
    const program = await activeProgram();
    const code = await findActiveCode(program, input.code);
    if (!code) throw loyaltyError('REFERRAL_CODE_INVALID', 'code');
    return createReferral(context, program, code, { ...input, field: 'code', skipFraud: false });
  }

  /**
   * BR-F20-61–63: creates the referral of a friend after the self-referral, one live referral and
   * new customer checks, scores it and gives the welcome reward when it comes on signup.
   */
  async function createReferral(
    context: OperationContext,
    program: ProgramRow,
    code: CodeRow,
    input: {
      refereeId: string;
      currency: string | null;
      source: ReferralRow['source'];
      field: string;
      skipFraud: boolean;
    },
  ): Promise<ReferralRow> {
    const environment = environmentOf(context);
    const { refereeId, field } = input;
    const people = await deps.customers.find(environment.id, [code.customer_id, refereeId]);
    const referrer = people.get(code.customer_id);
    const referee = people.get(refereeId);
    if (!referrer || !referee) throw loyaltyError('REFERRAL_CODE_INVALID', field);
    const refereeEmail = normalizeEmail(referee.email);
    // BR-F20-61: self-referral by id or normalized e-mail (AC-F20-27).
    if (referrer.id === referee.id || normalizeEmail(referrer.email) === refereeEmail) {
      throw loyaltyError('REFERRAL_SELF_REFERRAL', field);
    }
    // BR-F20-62: one live referral per friend.
    const [live] = await db
      .select({ id: schema.referral.id })
      .from(schema.referral)
      .where(
        and(
          sql`(${schema.referral.referee_customer_id} = ${refereeId} or ${schema.referral.referee_email_normalized} = ${refereeEmail}::citext)`,
          sql`${schema.referral.status} not in ('rejected', 'expired')`,
        ),
      )
      .limit(1);
    if (live) throw loyaltyError('REFERRAL_ALREADY_REFERRED', field);
    if (program.new_customers_only) {
      const orders = await service(
        handlers,
        orderList,
        { first: 5, filter: JSON.stringify({ customer_id: { eq: cus(refereeId) } }) },
        { ...context, principal: { ...context.principal, permissions: new Set() } },
      );
      if (orders.items.some((order) => order.status !== 'cancelled')) {
        throw loyaltyError('REFERRAL_NOT_ELIGIBLE', field);
      }
    }
    const now = new Date();
    const { score, signals } = input.skipFraud
      ? { score: 0, signals: [] }
      : await fraudScore(program, { id: referrer.id, email: referrer.email }, referee.email, now);
    const settings = program.fraud_settings;
    const rejected = score >= settings.reject_threshold && settings.auto_reject;
    const [invited] = await db
      .select({ id: schema.referralInvitation.id })
      .from(schema.referralInvitation)
      .where(
        and(
          eq(schema.referralInvitation.customer_id, referrer.id),
          eq(schema.referralInvitation.email_hash, emailHash(referee.email)),
        ),
      )
      .limit(1);
    const { type: actorType, id: actorId } = context.principal.actor;
    const id = newId();
    const [created] = await db
      .insert(schema.referral)
      .values({
        id,
        referral_program_id: program.id,
        referral_code_id: code.id,
        referrer_customer_id: referrer.id,
        referee_customer_id: refereeId,
        referee_email: referee.email,
        referee_email_normalized: refereeEmail,
        source: input.source !== 'admin' && invited ? 'email_invite' : input.source,
        status: rejected ? 'rejected' : 'pending',
        ...(rejected ? { rejected_reason: 'fraud' as const, rejected_at: now } : {}),
        // Staff vouch for it: the first order does not hold it either (§8.12).
        ...(input.skipFraud
          ? {
              review_decision: 'approved' as const,
              reviewed_by_type: actorType,
              reviewed_by_id: actorId,
            }
          : {}),
        expires_at: new Date(now.getTime() + program.qualification_window_days * DAY_MS),
        fraud_score: score,
        fraud_signals: signals,
        referrer_reward_snapshot: program.referrer_reward,
        referee_reward_snapshot: program.referee_reward,
        created_by_type: input.source === 'admin' ? actorType : 'customer',
        created_by_id: input.source === 'admin' ? actorId : refereeId,
      })
      .onConflictDoNothing()
      .returning();
    if (!created) throw loyaltyError('REFERRAL_ALREADY_REFERRED', field);
    await db
      .update(schema.referralCode)
      .set({ signup_count: sql`${schema.referralCode.signup_count} + 1` })
      .where(eq(schema.referralCode.id, code.id));
    await emit(context, 'referral.created', id, {
      referral_id: rfl(id),
      referrer_customer_id: cus(referrer.id),
      referee_customer_id: cus(refereeId),
      referee_email_masked: maskEmail(referee.email),
      source: created.source,
      code: code.code,
      fraud_score: score,
    });
    let row = created;
    if (rejected) {
      await emit(context, 'referral.rejected', id, {
        referral_id: rfl(id),
        referrer_customer_id: cus(referrer.id),
        referee_customer_id: cus(refereeId),
        reason: 'fraud',
        fraud_score: score,
        fraud_signals: signals,
      });
    } else if (program.referee_reward_timing === 'on_signup') {
      // BR-F20-63: the welcome reward right away.
      const issued = await issueReward(
        handlers,
        { ...context, principal: { ...context.principal, actor: SYSTEM } },
        created,
        'referee',
        program.referee_reward,
        refereeId,
        input.currency,
        now,
      );
      const [updated] = await db
        .update(schema.referral)
        .set({ ...issuedColumns('referee', issued), referee_reward_issued_at: now })
        .where(eq(schema.referral.id, id))
        .returning();
      if (updated) row = updated;
    }
    return row;
  }

  type ProgramInput = Partial<z.output<typeof referralProgramUpdate.input>>;

  async function programValues(input: ProgramInput, context: OperationContext) {
    if (input.referrer_reward) await checkReward('referrer_reward', input.referrer_reward, context);
    if (input.referee_reward) await checkReward('referee_reward', input.referee_reward, context);
    const values: Partial<ProgramRow> = {};
    const keys = [
      'referrer_reward',
      'referee_reward',
      'referee_reward_timing',
      'min_order_by_currency',
      'require_return_window_passed',
      'qualification_window_days',
      'new_customers_only',
      'max_rewards_per_referrer',
      'cap_period',
      'fraud_settings',
      'code_prefix',
      'code_length',
      'share_url_template',
      'share_message',
      'allow_invites_by_email',
      'terms_url',
    ] as const;
    for (const key of keys) {
      if (input[key] !== undefined) (values as Record<string, unknown>)[key] = input[key];
    }
    return values;
  }

  async function audited(
    context: OperationContext,
    action: 'create' | 'update',
    before: ProgramRow | null,
    row: ProgramRow,
    changed: string[],
  ) {
    await writeAudit(deps.audit, context, {
      operation: context.operation,
      action,
      resource: { type: 'referral_program', id: row.id },
      ...(before ? { before } : {}),
      after: row,
    });
    await emit(context, 'referral.program.updated', row.id, {
      id: rfp(row.id),
      status: row.status,
      changed,
    });
  }

  async function setProgramStatus(
    context: OperationContext,
    status: 'active' | 'paused',
  ): Promise<ReferralProgram> {
    const before = await requireProgram();
    if (before.status === status) return presentProgram(before);
    if (status === 'paused' && before.status !== 'active') {
      throw new ApiError({
        code: 'STATE_TRANSITION',
        details: { from: before.status, to: status },
      });
    }
    const [row] = await db
      .update(schema.referralProgram)
      .set({
        status,
        version: before.version + 1,
        updated_at: new Date(),
        updated_by_type: context.principal.actor.type,
        updated_by_id: context.principal.actor.id,
      })
      .where(eq(schema.referralProgram.id, before.id))
      .returning();
    if (!row) throw notFound('referral_program');
    await audited(context, 'update', before, row, ['status']);
    return presentProgram(row);
  }

  return {
    programGet: (async () => presentProgram(await requireProgram())) satisfies OperationHandler<
      typeof referralProgramGet
    >,

    programCreate: (async (input, context) => {
      if (await programOf()) throw new ApiError({ code: 'CONFLICT', field: 'referral_program' });
      const loyalty = await loyaltyProgram();
      if (!loyalty) throw invalid('loyalty_program_id', 'required');
      const values = await programValues(input, context);
      const [row] = await db
        .insert(schema.referralProgram)
        .values({
          ...values,
          id: newId(),
          loyalty_program_id: loyalty.id,
          referrer_reward: input.referrer_reward,
          referee_reward: input.referee_reward,
          fraud_settings: input.fraud_settings ?? DEFAULT_FRAUD_SETTINGS,
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw notFound('referral_program');
      await audited(context, 'create', null, row, Object.keys(values));
      return presentProgram(row);
    }) satisfies OperationHandler<typeof referralProgramCreate>,

    programUpdate: (async (input, context) => {
      const before = await requireProgram();
      assertExpectedVersion(before.version, input.expected_version);
      const values = await programValues(input, context);
      const [row] = await db
        .update(schema.referralProgram)
        .set({
          ...values,
          version: before.version + 1,
          updated_at: new Date(),
          updated_by_type: context.principal.actor.type,
          updated_by_id: context.principal.actor.id,
        })
        .where(eq(schema.referralProgram.id, before.id))
        .returning();
      if (!row) throw notFound('referral_program');
      await audited(context, 'update', before, row, Object.keys(values));
      return presentProgram(row);
    }) satisfies OperationHandler<typeof referralProgramUpdate>,

    programActivate: (async (_input, context) =>
      setProgramStatus(context, 'active')) satisfies OperationHandler<
      typeof referralProgramActivate
    >,

    programPause: (async (_input, context) =>
      setProgramStatus(context, 'paused')) satisfies OperationHandler<typeof referralProgramPause>,

    referralList: (async (input, context) => {
      const resolved = resolveList(input, {
        sortable: ['created_at', 'fraud_score'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const referrer = input.referrer_customer_id
        ? decodePublicId('cus', input.referrer_customer_id)
        : null;
      if (input.referrer_customer_id && !referrer) {
        throw invalid('referrer_customer_id', 'invalid_reference');
      }
      const referee = input.referee_customer_id
        ? decodePublicId('cus', input.referee_customer_id)
        : null;
      if (input.referee_customer_id && !referee) {
        throw invalid('referee_customer_id', 'invalid_reference');
      }
      const cursorQuery = {
        op: 'referral.list',
        filter: {
          status: input.status ?? null,
          source: input.source ?? null,
          score: input.min_fraud_score ?? null,
          from: input.created_from ?? null,
          to: input.created_to ?? null,
          referrer,
          referee,
        },
        sort: resolved.sort,
      };
      const after = resolved.after
        ? context.cursors.verify(resolved.after, cursorQuery)
        : undefined;
      const found = await db.execute<{ id: string; created_at: Date; fraud_score: number }>(sql`
        select r.id, r.created_at, r.fraud_score from referral r
        where true
          ${input.status ? sql`and r.status = ${input.status}` : sql``}
          ${input.source ? sql`and r.source = ${input.source}` : sql``}
          ${input.min_fraud_score === undefined ? sql`` : sql`and r.fraud_score >= ${input.min_fraud_score}`}
          ${input.created_from ? sql`and r.created_at >= ${input.created_from}::timestamptz` : sql``}
          ${input.created_to ? sql`and r.created_at < ${input.created_to}::timestamptz` : sql``}
          ${referrer ? sql`and r.referrer_customer_id = ${referrer}` : sql``}
          ${referee ? sql`and r.referee_customer_id = ${referee}` : sql``}
          ${after ? sql`and ${keysetWhere(resolved.sort, after, REFERRAL_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, REFERRAL_SORT)}
        limit ${resolved.first + 1}`);
      const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.referral).where(inArray(schema.referral.id, ids));
      const codes = await codesById(rows.map((row) => row.referral_code_id));
      const people = await peopleOf(
        context,
        rows.flatMap((row) => [row.referrer_customer_id, row.referee_customer_id]),
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentReferral(row, codes.get(row.referral_code_id) ?? '', people)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof referralList>,

    referralGet: (async (input, context) =>
      present(await findReferral(input.id), context)) satisfies OperationHandler<
      typeof referralGet
    >,

    referralApprove: (async (input, context) => {
      const program = await requireProgram();
      const before = await findReferral(input.id, true);
      if (before.status !== 'on_hold') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { from: before.status } });
      }
      const now = new Date();
      const reviewed = {
        review_decision: 'approved' as const,
        review_note: input.note ?? null,
        reviewed_by_type: context.principal.actor.type,
        reviewed_by_id: context.principal.actor.id,
      };
      let row = await setStatus(
        context,
        before,
        { ...reviewed, status: 'awaiting_qualification' },
        now,
      );
      if (row.qualifies_at !== null && row.qualifies_at <= now) {
        row = await qualifyAndReward(handlers, context, program, row, row.order_currency, now);
      }
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: 'update',
        resource: { type: 'referral', id: row.id },
        before,
        after: row,
      });
      return present(row, context);
    }) satisfies OperationHandler<typeof referralApprove>,

    referralReject: (async (input, context) => {
      const before = await findReferral(input.id, true);
      if (!LIVE.includes(before.status) && before.status !== 'qualified') {
        throw new ApiError({ code: 'STATE_TRANSITION', details: { from: before.status } });
      }
      const row = await setStatus(
        context,
        before,
        {
          status: 'rejected',
          rejected_reason: input.reason ?? 'manual',
          review_decision: 'rejected',
          review_note: input.note ?? null,
          reviewed_by_type: context.principal.actor.type,
          reviewed_by_id: context.principal.actor.id,
        },
        new Date(),
      );
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: 'update',
        resource: { type: 'referral', id: row.id },
        before,
        after: row,
      });
      const codeId = input.revoke_referee_voucher ? row.referee_voucher_code_id : null;
      const revoked = codeId !== null && (await voucherCodeUnused(codeId));
      if (revoked) {
        await service(
          handlers,
          voucherCodeUpdate,
          { id: encodePublicId('vcc', codeId), is_active: false },
          context,
        );
      }
      return { ...(await present(row, context)), referee_voucher_revoked: revoked };
    }) satisfies OperationHandler<typeof referralReject>,

    codeList: (async (input, context) => {
      const resolved = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const customer = input.customer_id ? decodePublicId('cus', input.customer_id) : null;
      if (input.customer_id && !customer) throw invalid('customer_id', 'invalid_reference');
      const cursorQuery = {
        op: 'referral_code.list',
        filter: { customer, search: input.search ?? null },
        sort: resolved.sort,
      };
      const after = resolved.after
        ? context.cursors.verify(resolved.after, cursorQuery)
        : undefined;
      const found = await db.execute<{ id: string; created_at: Date }>(sql`
        select c.id, c.created_at from referral_code c
        where true
          ${customer ? sql`and c.customer_id = ${customer}` : sql``}
          ${input.search ? sql`and c.code::text ilike ${`%${input.search.replaceAll(/[%_\\]/g, '')}%`}` : sql``}
          ${after ? sql`and ${keysetWhere(resolved.sort, after, CODE_SORT)}` : sql``}
        order by ${orderBy(resolved.sort, CODE_SORT)}
        limit ${resolved.first + 1}`);
      const page = buildPage(found.rows, resolved, cursorQuery, context.cursors);
      const ids = page.items.map((row) => row.id);
      const rows =
        ids.length === 0
          ? []
          : await db.select().from(schema.referralCode).where(inArray(schema.referralCode.id, ids));
      const people = await peopleOf(
        context,
        rows.map((row) => row.customer_id),
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      return {
        items: ids.flatMap((id) => {
          const row = byId.get(id);
          return row ? [presentCode(row, people)] : [];
        }),
        page_info: page.page_info,
      };
    }) satisfies OperationHandler<typeof referralCodeList>,

    codeRegenerate: (async (input, context) => {
      const program = await requireProgram();
      const customerId = await registeredCustomer(input.customer_id, 'customer_id', context);
      await db
        .update(schema.referralCode)
        .set({ status: 'disabled', updated_at: new Date() })
        .where(
          and(
            eq(schema.referralCode.referral_program_id, program.id),
            eq(schema.referralCode.customer_id, customerId),
            eq(schema.referralCode.status, 'active'),
            eq(schema.referralCode.is_vanity, false),
          ),
        );
      const row = await codeOf(program, customerId, true);
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: 'create',
        resource: { type: 'referral_code', id: row.id, display: row.code },
        after: row,
      });
      return presentOneCode(row, context);
    }) satisfies OperationHandler<typeof referralCodeRegenerate>,

    codeSetVanity: (async (input, context) => {
      const program = await requireProgram();
      const customerId = await registeredCustomer(input.customer_id, 'customer_id', context);
      const code = input.code.toUpperCase();
      const [taken] = await db
        .select()
        .from(schema.referralCode)
        .where(sql`${schema.referralCode.code} = ${code}::citext`)
        .limit(1);
      if (
        RESERVED.has(code) ||
        (taken && taken.customer_id !== customerId) ||
        (await voucherCodeExists(code))
      ) {
        throw loyaltyError('REFERRAL_CODE_TAKEN', 'code');
      }
      if (taken?.status === 'active') return presentOneCode(taken, context);
      const now = new Date();
      await db
        .update(schema.referralCode)
        .set({ status: 'disabled', updated_at: now })
        .where(
          and(
            eq(schema.referralCode.referral_program_id, program.id),
            eq(schema.referralCode.customer_id, customerId),
            eq(schema.referralCode.status, 'active'),
            eq(schema.referralCode.is_vanity, true),
          ),
        );
      const [row] = taken
        ? await db
            .update(schema.referralCode)
            .set({ status: 'active', is_vanity: true, updated_at: now })
            .where(eq(schema.referralCode.id, taken.id))
            .returning()
        : await db
            .insert(schema.referralCode)
            .values({
              id: newId(),
              referral_program_id: program.id,
              customer_id: customerId,
              code,
              is_vanity: true,
              created_by_type: context.principal.actor.type,
              created_by_id: context.principal.actor.id,
            })
            .onConflictDoNothing()
            .returning();
      if (!row) throw loyaltyError('REFERRAL_CODE_TAKEN', 'code');
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: taken ? 'update' : 'create',
        resource: { type: 'referral_code', id: row.id, display: row.code },
        after: row,
      });
      return presentOneCode(row, context);
    }) satisfies OperationHandler<typeof referralCodeSetVanity>,

    codeDisable: (async (input, context) => {
      const id = decodePublicId('rfc', input.id);
      if (!id) throw notFound('id');
      const [row] = await db
        .update(schema.referralCode)
        .set({ status: 'disabled', updated_at: new Date() })
        .where(eq(schema.referralCode.id, id))
        .returning();
      if (!row) throw notFound('id');
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: 'update',
        resource: { type: 'referral_code', id: row.id, display: row.code },
        after: row,
      });
      return presentOneCode(row, context);
    }) satisfies OperationHandler<typeof referralCodeDisable>,

    storefrontMe: (async (input, context) => {
      const program = await activeProgram();
      const customerId = shopper(context);
      const environment = environmentOf(context);
      const found = await deps.customers.find(environment.id, [customerId]);
      const customer = found.get(customerId);
      if (!customer || customer.is_guest_profile || customer.status !== 'active') {
        throw new ApiError({ code: 'UNAUTHENTICATED' });
      }
      const channel = await channelCurrency(environment.id, input.channel);
      const code = await sharedCode(program, customerId);
      const shareUrl = await shareUrlOf(program, channel.id, code.code);
      const rows = await db
        .select()
        .from(schema.referral)
        .where(eq(schema.referral.referrer_customer_id, customerId))
        .orderBy(sql`${schema.referral.created_at} desc`)
        .limit(50);
      const [counts] = await db
        .select({
          clicks: sql<number>`coalesce(sum(${schema.referralCode.click_count}), 0)::int`,
          signups: sql<number>`coalesce(sum(${schema.referralCode.signup_count}), 0)::int`,
          qualified: sql<number>`coalesce(sum(${schema.referralCode.qualified_count}), 0)::int`,
          rewarded: sql<number>`coalesce(sum(${schema.referralCode.rewarded_count}), 0)::int`,
        })
        .from(schema.referralCode)
        .where(eq(schema.referralCode.customer_id, customerId));
      const left = program.allow_invites_by_email
        ? await invitesLeft(customerId, new Date())
        : null;
      // Their own use of a friend's code; one refused as abuse says nothing about a reward.
      const [own] = await db
        .select()
        .from(schema.referral)
        .where(
          and(
            eq(schema.referral.referee_customer_id, customerId),
            sql`coalesce(${schema.referral.rejected_reason}, '') not in ('fraud', 'manual')`,
          ),
        )
        .orderBy(sql`${schema.referral.created_at} desc`)
        .limit(1);
      const [earned] = await db
        .select({ points: sql<number>`coalesce(sum(l.points), 0)::int` })
        .from(sql`loyalty_points_ledger l`)
        .where(
          sql`l.source_type = 'referral' and l.entry_type = 'earn' and l.member_id in (select id from loyalty_member where customer_id = ${customerId})`,
        );
      return {
        code: code.code,
        share_url: shareUrl,
        share_message: (await localizedOne('referral_program', program, localeOf(context)))
          .share_message,
        referrer_reward: rewardSummary(program.referrer_reward, channel.currency),
        referee_reward: rewardSummary(program.referee_reward, channel.currency),
        terms_url: program.terms_url,
        invites: { enabled: left !== null, remaining_today: left ?? 0 },
        stats: {
          clicks: counts?.clicks ?? 0,
          signups: counts?.signups ?? 0,
          qualified: counts?.qualified ?? 0,
          rewarded: counts?.rewarded ?? 0,
          points_earned: earned?.points ?? 0,
        },
        referrals: rows.map((row) => ({
          masked_email: maskEmail(row.referee_email),
          status: row.status,
          created_at: row.created_at.toISOString(),
          reward_code: row.referrer_voucher_code,
        })),
        welcome: own
          ? {
              status: own.status,
              reward: rewardSummary(
                own.referee_reward_snapshot ?? { type: 'none' },
                channel.currency,
              ),
              voucher_code: own.referee_voucher_code,
            }
          : null,
      };
    }) satisfies OperationHandler<typeof storefrontReferralMe>,

    storefrontValidateCode: (async (input, context) => {
      const program = await programOf();
      const code = program?.status === 'active' ? await findActiveCode(program, input.code) : null;
      if (!program || !code) return { valid: false, referrer_initial: null, referee_reward: null };
      const environment = environmentOf(context);
      const channel = await channelCurrency(environment.id, input.channel);
      const found = await deps.customers.find(environment.id, [code.customer_id]);
      const first = found.get(code.customer_id)?.first_name?.trim() ?? '';
      return {
        valid: true,
        referrer_initial: first ? first.slice(0, 1).toUpperCase() : null,
        referee_reward: rewardSummary(program.referee_reward, channel.currency),
      };
    }) satisfies OperationHandler<typeof storefrontReferralValidateCode>,

    storefrontTrackClick: (async (input) => {
      const program = await programOf();
      if (program?.status === 'active') {
        await db
          .update(schema.referralCode)
          .set({
            click_count: sql`${schema.referralCode.click_count} + 1`,
            last_click_at: new Date(),
          })
          .where(
            and(
              eq(schema.referralCode.referral_program_id, program.id),
              sql`${schema.referralCode.code} = ${input.code.trim()}::citext`,
              eq(schema.referralCode.status, 'active'),
            ),
          );
      }
      return { ok: true as const };
    }) satisfies OperationHandler<typeof storefrontReferralTrackClick>,

    storefrontApplyCode: (async (input, context) => {
      const refereeId = shopper(context);
      const channel = await channelCurrency(environmentOf(context).id, input.channel);
      const row = await applyCode(context, {
        code: input.code,
        refereeId,
        currency: channel.currency,
        source: input.source ?? 'code_at_signup',
      });
      return {
        referral_id: rfl(row.id),
        status: row.status,
        referee_reward: rewardSummary(
          row.referee_reward_snapshot ?? { type: 'none' },
          channel.currency,
        ),
        referee_voucher_code: row.referee_voucher_code,
      };
    }) satisfies OperationHandler<typeof storefrontReferralApplyCode>,

    storefrontInviteSend: (async (input, context) => {
      const program = await activeProgram();
      if (!program.allow_invites_by_email) throw loyaltyError('REFERRAL_PROGRAM_INACTIVE');
      const customerId = shopper(context);
      const environment = environmentOf(context);
      if (input.message && LINK.test(input.message)) throw invalid('message', 'no_links');
      const channel = await channelCurrency(environment.id, input.channel);
      // The customer's row serialises their invitations, so the limits hold.
      await db.execute(sql`select 1 from customer where id = ${customerId} for update`);
      const found = await deps.customers.find(environment.id, [customerId]);
      const referrer = found.get(customerId);
      if (!referrer || referrer.is_guest_profile || referrer.status !== 'active') {
        throw new ApiError({ code: 'UNAUTHENTICATED' });
      }
      const now = new Date();
      const own = emailHash(referrer.email);
      const emails = new Map(input.emails.map((email) => [emailHash(email), email.trim()]));
      emails.delete(own);
      const remaining = await invitesLeft(customerId, now);
      if (emails.size > remaining) {
        throw loyaltyError('REFERRAL_INVITE_LIMIT', 'emails', { remaining_today: remaining });
      }
      const code = await sharedCode(program, customerId);
      const inviteUrl = await shareUrlOf(program, channel.id, code.code);
      const recent =
        emails.size === 0
          ? []
          : await db
              .select({ hash: schema.referralInvitation.email_hash })
              .from(schema.referralInvitation)
              .where(
                and(
                  inArray(schema.referralInvitation.email_hash, [...emails.keys()]),
                  sql`${schema.referralInvitation.created_at} > ${new Date(now.getTime() - 30 * DAY_MS)}`,
                ),
              );
      const skip = new Set(recent.map((row) => row.hash));
      const reward = rewardSummary(program.referee_reward, channel.currency);
      for (const [hash, email] of emails) {
        // Counted also when it is not sent again, so the answer tells nothing about the address.
        const id = newId();
        await db.insert(schema.referralInvitation).values({
          id,
          referral_program_id: program.id,
          customer_id: customerId,
          email_hash: hash,
          created_at: now,
        });
        if (skip.has(hash)) continue;
        await deps.invites.send(context, {
          id,
          email,
          channelId: channel.id,
          locale: localeOf(context) ?? null,
          referrerName: referrer.first_name?.trim() ?? maskEmail(referrer.email) ?? '',
          message: input.message ? input.message : null,
          inviteUrl,
          reward,
        });
      }
      return { ok: true as const, remaining_today: remaining - emails.size };
    }) satisfies OperationHandler<typeof storefrontReferralInviteSend>,

    createManual: (async (input, context) => {
      const program = await activeProgram();
      const referrerId = await registeredCustomer(
        input.referrer_customer_id,
        'referrer_customer_id',
        context,
      );
      const refereeId = await registeredCustomer(
        input.referee_customer_id,
        'referee_customer_id',
        context,
      );
      const channel = input.channel_id
        ? await channelCurrency(environmentOf(context).id, input.channel_id)
        : null;
      if (!channel && program.referee_reward.type === 'store_credit') {
        throw invalid('channel_id', 'required');
      }
      const row = await createReferral(context, program, await codeOf(program, referrerId), {
        refereeId,
        currency: channel?.currency ?? null,
        source: 'admin',
        field: 'referee_customer_id',
        skipFraud: input.skip_fraud ?? false,
      });
      await writeAudit(deps.audit, context, {
        operation: context.operation,
        action: 'create',
        resource: { type: 'referral', id: row.id },
        after: row,
      });
      return present(row, context);
    }) satisfies OperationHandler<typeof referralCreateManual>,

    /** F14 `SignupReferrals`: a refused code never fails the registration. */
    signup: {
      usable: async (code) => {
        const program = await programOf();
        return program?.status === 'active' && (await findActiveCode(program, code)) !== undefined;
      },
      apply: async (context, input) => {
        const currencies = await deps.channels.currencies(environmentOf(context).id, [
          input.channelId,
        ]);
        try {
          await db.transaction(() =>
            applyCode(context, {
              code: input.code,
              refereeId: input.customerId,
              currency: currencies.get(input.channelId) ?? null,
              source: 'code_at_signup',
            }),
          );
          return true;
        } catch (error) {
          if (error instanceof ApiError) return false;
          throw error;
        }
      },
    } satisfies SignupReferrals,
  };
}
