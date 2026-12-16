// F12 §8.7 channel price derivation (slice F12.10) as pure functions. Amounts are 4-decimal integer
// units (`taxes/engine/money.ts`), rates ten-decimal units (`@commerce/contracts` `parseRate`),
// percents 4-decimal units (12.5 % = 125000n).
import {
  divRoundHalfUp,
  formatDecimal,
  parseDecimal,
  roundCurrency,
} from '../taxes/engine/money.js';
import { psychologicalRound, type Rounding } from './engine.js';

const ONE = 10_000n;
const RATE_ONE = 10n ** 10n;
const HUNDRED = 100n * ONE;

export type RuleRounding = Rounding | 'nearest_minor' | 'custom_ending';
export type MarginPolicy = 'raise_to_min_margin' | 'skip' | 'apply_and_flag';

/** What a run needs of a rule, parsed. */
export type RuleMath = {
  rate: bigint;
  markup: bigint;
  rounding: RuleRounding;
  customEnding: bigint | null;
  roundingMinPrice: bigint;
  applyToCompareAt: boolean;
  convertCost: boolean;
  minMargin: bigint | null;
  marginPolicy: MarginPolicy;
  decimals: number;
};

const ceilDiv = (num: bigint, den: bigint): bigint => {
  const q = num / den;
  return num % den === 0n || num < 0n ? q : q + 1n;
};
const majorUnit = (decimals: number): bigint => (decimals === 0 ? 100n * ONE : ONE);
const minorUnit = (decimals: number): bigint => 10n ** BigInt(4 - decimals);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** The rate with the FX buffer: `rate × (1 + adjust/100)`, ten decimals. */
export function effectiveRate(rate: bigint, adjustPercent: bigint): bigint {
  return divRoundHalfUp(rate * (HUNDRED + adjustPercent), HUNDRED);
}

/** `|now / last − 1| > guard` (BR-F12-64); percents in 4-decimal units. */
export function guardTripped(now: bigint, last: bigint | null, guardPercent: bigint): boolean {
  if (last === null || last === 0n) return false;
  const moved = now > last ? now - last : last - now;
  return moved * HUNDRED > guardPercent * last;
}

/** `psychological_round(x, mode, ccy, custom?)` of §8.7.3 with the rule's extra modes. */
export function roundRule(
  x: bigint,
  mode: RuleRounding,
  decimals: number,
  custom: bigint | null,
): bigint {
  if (mode === 'nearest_minor') return roundCurrency(x, 1n, decimals);
  if (mode === 'custom_ending') {
    const unit = majorUnit(decimals);
    const ending = custom ?? 0n;
    return ceilDiv(x - ending, unit) * unit + ending;
  }
  return psychologicalRound(x, mode, decimals);
}

/** `psychological_round_up`: the same mode, never below `x` (§8.7.3). */
export function roundRuleUp(
  x: bigint,
  mode: RuleRounding,
  decimals: number,
  custom: bigint | null,
): bigint {
  const unit = majorUnit(decimals);
  switch (mode) {
    case 'none':
    case 'nearest_minor':
      return ceilDiv(x, minorUnit(decimals)) * minorUnit(decimals);
    case 'nearest_unit':
      return ceilDiv(x, unit) * unit;
    case 'nearest_5':
      return ceilDiv(x, 5n * unit) * 5n * unit;
    case 'nearest_10':
      return ceilDiv(x, 10n * unit) * 10n * unit;
    case 'up_to_99':
    case 'up_to_95':
    case 'up_to_90':
    case 'up_to_00':
    case 'custom_ending':
      // These endings already round up.
      return roundRule(x, mode, decimals, custom);
  }
}

/** `amount × rate × (1 + markup/100)` before rounding, 4 decimals. */
export function convert(amount: bigint, rate: bigint, markup: bigint): bigint {
  return divRoundHalfUp(amount * rate * (HUNDRED + markup), RATE_ONE * HUNDRED);
}

/** `derive(amount, fx, rule, ccy)` of §8.7.2. */
export function derive(amount: bigint, rule: RuleMath): { raw: bigint; rounded: bigint } {
  const raw = convert(amount, rule.rate, rule.markup);
  const minor = minorUnit(rule.decimals);
  if (raw < rule.roundingMinPrice) {
    return { raw, rounded: max(roundCurrency(raw, 1n, rule.decimals), minor) };
  }
  return {
    raw,
    rounded: max(roundRule(raw, rule.rounding, rule.decimals, rule.customEnding), minor),
  };
}

/** The converted cost: `round_c(cost × fx)`, no markup. */
export function convertCost(cost: bigint, rule: RuleMath): bigint {
  return roundCurrency(cost * rule.rate, RATE_ONE, rule.decimals);
}

/**
 * Net of a target price and back (BR-F12-65): `netOf` takes a 4-decimal amount; gross-mode channels
 * divide by the variant's rate in the default country. `net100` is the net of 100.0000.
 */
export type NetFactor = { net100: bigint };
const netOf = (amount: bigint, factor: NetFactor) =>
  divRoundHalfUp(amount * factor.net100, HUNDRED);
const grossOf = (net: bigint, factor: NetFactor) =>
  factor.net100 === 0n ? net : ceilDiv(net * HUNDRED, factor.net100);

/** Net margin over cost in percent (4-decimal units); null without a positive net. */
export function marginPercent(price: bigint, cost: bigint, factor: NetFactor): bigint | null {
  const net = netOf(price, factor);
  if (net <= 0n) return null;
  return divRoundHalfUp((net - cost) * HUNDRED, net);
}

export type MarginOutcome =
  | { kind: 'ok'; price: bigint }
  | { kind: 'raised'; price: bigint }
  | { kind: 'flagged'; price: bigint }
  | { kind: 'skip'; price: bigint };

/** `apply_margin(price, cost, rule, v, T)` of §8.7.2. */
export function applyMargin(
  price: bigint,
  cost: bigint | null,
  rule: RuleMath,
  factor: NetFactor,
): MarginOutcome {
  if (rule.minMargin === null || cost === null) return { kind: 'ok', price };
  const net = netOf(price, factor);
  if (net > 0n && (net - cost) * HUNDRED >= rule.minMargin * net) return { kind: 'ok', price };
  switch (rule.marginPolicy) {
    case 'skip':
      return { kind: 'skip', price };
    case 'apply_and_flag':
      return { kind: 'flagged', price };
    case 'raise_to_min_margin': {
      const minNet = ceilDiv(cost * HUNDRED, HUNDRED - rule.minMargin);
      const minPrice = grossOf(minNet, factor);
      return {
        kind: 'raised',
        price: roundRuleUp(minPrice, rule.rounding, rule.decimals, rule.customEnding),
      };
    }
  }
}

export type SourceListing = {
  price: string | null;
  compare_at: string | null;
  cost: string | null;
};

export type VariantPlan = {
  flags: (
    | 'locked'
    | 'no_source_price'
    | 'no_target_listing'
    | 'raised_to_margin'
    | 'below_margin'
    | 'skipped_margin'
    | 'unchanged'
    | 'created'
  )[];
  /** Whether the target listing is written. */
  write: boolean;
  raw: bigint | null;
  rounded: bigint | null;
  price: bigint | null;
  compareAt: bigint | null;
  cost: bigint | null;
  margin: bigint | null;
};

const amountOf = (value: string | null | undefined) =>
  value === null || value === undefined ? null : parseDecimal(value);

/** One variant of a run (§8.7.1 loop body). */
export function planVariant(input: {
  rule: RuleMath;
  source: SourceListing | undefined;
  target: SourceListing | undefined;
  locked: boolean;
  createMissing: boolean;
  factor: NetFactor;
}): VariantPlan {
  const empty: VariantPlan = {
    flags: [],
    write: false,
    raw: null,
    rounded: null,
    price: null,
    compareAt: null,
    cost: null,
    margin: null,
  };
  const sourcePrice = amountOf(input.source?.price);
  if (sourcePrice === null) return { ...empty, flags: ['no_source_price'] };
  if (input.locked) return { ...empty, flags: ['locked'] };
  if (!input.target && !input.createMissing) return { ...empty, flags: ['no_target_listing'] };
  const { rule } = input;
  const { raw, rounded } = derive(sourcePrice, rule);
  const sourceCost = amountOf(input.source?.cost);
  const cost =
    rule.convertCost && sourceCost !== null
      ? convertCost(sourceCost, rule)
      : amountOf(input.target?.cost);
  const margin = applyMargin(rounded, cost, rule, input.factor);
  const flags: VariantPlan['flags'] = [];
  if (margin.kind === 'skip') {
    return {
      ...empty,
      flags: ['skipped_margin'],
      raw,
      rounded,
      cost,
      margin: cost === null ? null : marginPercent(rounded, cost, input.factor),
    };
  }
  if (margin.kind === 'raised') flags.push('raised_to_margin');
  if (margin.kind === 'flagged') flags.push('below_margin');
  const price = margin.price;
  const sourceCompare = amountOf(input.source?.compare_at);
  let compareAt =
    rule.applyToCompareAt && sourceCompare !== null
      ? derive(sourceCompare, rule).rounded
      : amountOf(input.target?.compare_at);
  if (compareAt !== null && compareAt <= price) compareAt = null;
  const target = input.target;
  const same =
    target !== undefined &&
    amountOf(target.price) === price &&
    amountOf(target.compare_at) === compareAt &&
    amountOf(target.cost) === cost;
  if (same) flags.push('unchanged');
  if (!target) flags.push('created');
  return {
    flags,
    write: !same,
    raw,
    rounded,
    price,
    compareAt,
    cost,
    margin: cost === null ? null : marginPercent(price, cost, input.factor),
  };
}

export const money = (units: bigint | null, decimals: number) =>
  units === null ? null : formatDecimal(roundCurrency(units, 1n, decimals), decimals);
