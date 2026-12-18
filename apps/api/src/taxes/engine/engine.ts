// F12 §8.2–8.5: the flat-rate tax engine. Pure functions over prepared inputs (rate rows, classes,
// configuration); the handlers load them inside the environment scope.
import type { TaxResult } from '@commerce/contracts';
import { taxError } from '../errors.js';
import {
  HUNDRED_PERCENT,
  allocate,
  divRoundHalfUp,
  formatDecimal,
  formatRate,
  parseDecimal,
  roundCurrency,
} from './money.js';

export type Scheme = TaxResult['lines'][number]['tax_scheme'];
type Source = TaxResult['source'];

export type RateRow = {
  tax_class_id: string | null;
  country_code: string;
  subdivision_code: string | null;
  /** Percent with four places, `19.0000`. */
  rate: string;
  label: string | null;
  valid_from: string | null;
  valid_until: string | null;
};

export type ClassInfo = {
  id: string | null;
  code: string;
  name: string;
  rate_category: string;
};

/** The effective channel configuration for one tax address (§8.1). */
export type EngineConfig = {
  charge_taxes: boolean;
  shipping_mode: 'tax_class' | 'weighted_by_lines';
  reverse_charge: boolean;
  entered_gross: boolean;
  display_gross: boolean;
  gross_basis: 'stable_gross' | 'stable_net';
  zero_rated_gross: 'remove_reference_tax' | 'keep_gross';
};

export type EngineEnvironment = {
  origin_country: string | null;
  origin_subdivision: string | null;
  eu_rate_basis: 'destination' | 'origin';
  missing_rate_policy: 'zero' | 'use_country_default' | 'error';
  /** Countries with a local VAT registration (§5.3 `vat_registrations`). */
  registered_countries: readonly string[];
};

export type Territory = {
  isEuMember(country: string): boolean;
  inEuVatTerritory(country: string, subdivision: string | null): boolean;
};

export type Exemption = {
  kind: 'exempt' | 'reverse_charge';
  detail: Record<string, unknown>;
};

export type EngineLine = {
  id: string;
  quantity: number;
  /** Post-discount total in the entry basis, 4-decimal units. */
  total: bigint;
  taxClass: ClassInfo;
  isShippingRequired: boolean;
};

export type EngineInput = {
  currency: string;
  decimals: number;
  channelDefaultCountry: string;
  address: { country: string; country_area: string | null };
  taxPoint: string;
  config: EngineConfig;
  env: EngineEnvironment;
  territory: Territory;
  rates: readonly RateRow[];
  lines: readonly EngineLine[];
  shipping: { total: bigint; taxClass: ClassInfo } | null;
  /** From F12.4 and F12.5; absent until those slices. */
  buyerVatValidFor?: (country: string) => boolean;
  /** F12.4: the evidence of the buyer's VAT ID check (vat_id, consultation number) for the breakdown. */
  buyerVatEvidence?: Record<string, unknown> | null;
  exemption?: Exemption | null;
  /**
   * F12.5 BR-F12-30: the customer's exemption matching a line's tax class (or the shipping), when
   * it differs per class. Takes precedence over `exemption`.
   */
  exemptionFor?: (taxClassId: string | null, shipping: boolean) => Exemption | null;
  manualExempt?: boolean;
  isEstimate: boolean;
  source: Source;
  trace: boolean;
  now: Date;
};

type Decision = {
  scheme: Scheme;
  /** 4-decimal percent units. */
  rate: bigint;
  country: string;
  subdivision: string | null;
  exemption: Exemption | null;
  label: string | null;
};

type Money = { net: bigint; gross: bigint; tax: bigint; rate: bigint };

type Warning = { code: string; details: Record<string, unknown> };
type TraceStep = { step: string; detail: Record<string, unknown> };

class Context {
  readonly warnings: Warning[] = [];
  readonly steps: TraceStep[] = [];
  constructor(readonly input: EngineInput) {}
  note(step: string, detail: Record<string, unknown>) {
    if (this.input.trace) this.steps.push({ step, detail });
  }
  warn(code: string, details: Record<string, unknown>) {
    if (
      !this.warnings.some(
        (w) => w.code === code && JSON.stringify(w.details) === JSON.stringify(details),
      )
    ) {
      this.warnings.push({ code, details });
    }
  }
}

function missingRate(classId: string | null, country: string) {
  return taxError('TAX_RATE_MISSING', 'tax_class_id', { tax_class_id: classId, country });
}

function validAt(row: RateRow, date: string): boolean {
  return (
    (row.valid_from === null || row.valid_from <= date) &&
    (row.valid_until === null || row.valid_until >= date)
  );
}

/**
 * §8.2 lookup order: (class, subdivision) → (class) → (default row, subdivision) → (default row);
 * the row valid on `date`, or `null` when none applies.
 */
export function findRateRow(
  rates: readonly RateRow[],
  date: string,
  classId: string | null,
  country: string,
  subdivision: string | null,
): RateRow | null {
  const candidates: [string | null, string | null][] = [
    [classId, subdivision],
    [classId, null],
    [null, subdivision],
    [null, null],
  ];
  for (const [candidateClass, candidateSub] of candidates) {
    const row = rates.find(
      (entry) =>
        entry.tax_class_id === candidateClass &&
        entry.country_code === country &&
        entry.subdivision_code === candidateSub &&
        validAt(entry, date),
    );
    if (row) return row;
  }
  return null;
}

function rateOrNull(
  ctx: Context,
  classId: string | null,
  country: string,
  subdivision: string | null,
): { rate: bigint; label: string | null } | null {
  const row = findRateRow(ctx.input.rates, ctx.input.taxPoint, classId, country, subdivision);
  if (!row) return null;
  ctx.note('rate_row', {
    tax_class_id: row.tax_class_id,
    country: row.country_code,
    subdivision: row.subdivision_code,
    rate: row.rate,
  });
  return { rate: parseDecimal(row.rate), label: row.label };
}

/** `rate()` of §8.2: the lookup, then the environment's missing-rate policy. */
function rate(
  ctx: Context,
  classId: string | null,
  country: string,
  subdivision: string | null,
): { rate: bigint; label: string | null } {
  const found = rateOrNull(ctx, classId, country, subdivision);
  if (found) return found;
  const { env } = ctx.input;
  switch (env.missing_rate_policy) {
    case 'zero':
      ctx.warn('MISSING_TAX_RATE', { tax_class_id: classId, country });
      return { rate: 0n, label: null };
    case 'use_country_default': {
      const fallback = env.origin_country ? rateOrNull(ctx, null, env.origin_country, null) : null;
      if (fallback) return fallback;
      ctx.warn('MISSING_TAX_RATE', { tax_class_id: classId, country });
      return { rate: 0n, label: null };
    }
    case 'error':
      throw missingRate(classId, country);
  }
}

/** §8.2 `determine_scheme`. */
function determineScheme(ctx: Context, taxClass: ClassInfo, shipping = false): Decision {
  const { config, address, env, territory } = ctx.input;
  const D = address.country;
  const S = address.country_area;
  const make = (
    scheme: Scheme,
    rateValue: bigint,
    country: string,
    subdivision: string | null,
    label: string | null = null,
    exemption: Exemption | null = null,
  ): Decision => ({ scheme, rate: rateValue, country, subdivision, label, exemption });

  if (!config.charge_taxes) return make('no_tax', 0n, D, null);
  if (taxClass.rate_category === 'not_taxable') return make('not_taxable', 0n, D, null);
  const exemption = ctx.input.exemptionFor?.(taxClass.id, shipping) ?? ctx.input.exemption ?? null;
  if (ctx.input.manualExempt === true || exemption?.kind === 'exempt') {
    return make('exempt', 0n, D, null, null, exemption);
  }
  const O = env.origin_country;
  const priced = (country: string, subdivision: string | null) => {
    const found = rate(ctx, taxClass.id, country, subdivision);
    return { rate: found.rate, label: found.label };
  };

  if (O !== null && territory.isEuMember(O)) {
    if (territory.inEuVatTerritory(D, S)) {
      if (D !== O) {
        const buyerValid = ctx.input.buyerVatValidFor?.(D) === true;
        if (config.reverse_charge && (buyerValid || exemption?.kind === 'reverse_charge')) {
          const evidence =
            buyerValid && exemption?.kind !== 'reverse_charge'
              ? { kind: 'reverse_charge' as const, detail: ctx.input.buyerVatEvidence ?? {} }
              : exemption;
          return make('reverse_charge', 0n, D, null, null, evidence);
        }
        if (env.eu_rate_basis === 'destination') {
          const found = priced(D, S);
          return make('oss', found.rate, D, S, found.label);
        }
        const found = priced(O, env.origin_subdivision);
        return make('origin_distance', found.rate, O, env.origin_subdivision, found.label);
      }
      const found = priced(O, S);
      return make('domestic', found.rate, O, S, found.label);
    }
    if (env.registered_countries.includes(D)) {
      const found = priced(D, S);
      return make('domestic', found.rate, D, S, found.label);
    }
    return make('export', 0n, D, null);
  }
  // Non-EU origin: a plain destination lookup of the rates the merchant configured.
  const configured = rateOrNull(ctx, taxClass.id, D, S);
  if (configured) return make('domestic', configured.rate, D, S, configured.label);
  if (O !== null && D !== O && env.missing_rate_policy === 'zero')
    return make('export', 0n, D, null);
  const found = priced(D, S);
  return make('domestic', found.rate, D, S, found.label);
}

/** The rate embedded in gross prices: the channel's default country, never an error. */
function referenceRate(ctx: Context, classId: string | null): bigint {
  const found = rateOrNull(ctx, classId, ctx.input.channelDefaultCountry, null);
  if (found) return found.rate;
  const { env } = ctx.input;
  if (env.missing_rate_policy === 'use_country_default' && env.origin_country) {
    return rateOrNull(ctx, null, env.origin_country, null)?.rate ?? 0n;
  }
  return 0n;
}

/** §8.3 `line_tax`. */
function lineTax(ctx: Context, total: bigint, classId: string | null, decision: Decision): Money {
  const { config, decimals } = ctx.input;
  const T = total;
  const r = decision.rate;
  if (decision.scheme === 'no_tax') return { net: T, gross: T, tax: 0n, rate: 0n };
  if (config.entered_gross) {
    if (r === 0n) {
      if (config.zero_rated_gross === 'remove_reference_tax' && decision.scheme !== 'not_taxable') {
        const ref = referenceRate(ctx, classId);
        const net = roundCurrency(T * HUNDRED_PERCENT, HUNDRED_PERCENT + ref, decimals);
        return { net, gross: net, tax: 0n, rate: 0n };
      }
      return { net: T, gross: T, tax: 0n, rate: 0n };
    }
    const ref = referenceRate(ctx, classId);
    if (config.gross_basis === 'stable_net' && r !== ref) {
      const net = roundCurrency(T * HUNDRED_PERCENT, HUNDRED_PERCENT + ref, decimals);
      const tax = roundCurrency(net * r, HUNDRED_PERCENT, decimals);
      return { net, gross: net + tax, tax, rate: r };
    }
    const tax = roundCurrency(T * r, HUNDRED_PERCENT + r, decimals);
    return { net: T - tax, gross: T, tax, rate: r };
  }
  const tax = roundCurrency(T * r, HUNDRED_PERCENT, decimals);
  return { net: T, gross: T + tax, tax, rate: r };
}

type LineOut = TaxResult['lines'][number];
type Breakdown = LineOut['tax_breakdown'];

function buildOutput(
  ctx: Context,
  id: string,
  taxClass: ClassInfo,
  decision: Decision,
  money: Money,
  quantity: number | null,
  components: Breakdown['components'],
): LineOut {
  const { decimals, currency, source, now } = ctx.input;
  const places = decimals;
  const text = (units: bigint) => formatDecimal(units, places);
  const per = (units: bigint) =>
    quantity === null || quantity < 1
      ? null
      : text(roundCurrency(units, BigInt(quantity), decimals));
  const rateText = formatRate(money.rate);
  const exemption =
    decision.exemption === null
      ? null
      : decision.scheme === 'exempt'
        ? decision.exemption.detail
        : null;
  const reverse = decision.scheme === 'reverse_charge' ? (decision.exemption?.detail ?? {}) : null;
  return {
    id,
    total_net: text(money.net),
    total_gross: text(money.gross),
    tax_amount: text(money.tax),
    tax_rate: rateText,
    unit_net: per(money.net),
    unit_gross: per(money.gross),
    tax_class_id: taxClass.id,
    tax_class_name: taxClass.name,
    tax_country: decision.country,
    tax_subdivision: decision.subdivision,
    tax_scheme: decision.scheme,
    tax_breakdown: {
      source,
      provider: null,
      scheme: decision.scheme,
      country: decision.country,
      subdivision: decision.subdivision,
      tax_class: { id: taxClass.id, name: taxClass.name, rate_category: taxClass.rate_category },
      rate: rateText,
      jurisdictions:
        money.rate === 0n && components === null
          ? []
          : [
              {
                name: decision.country,
                type: 'country',
                rate: rateText,
                amount: text(money.tax),
                label: decision.label,
              },
            ],
      taxable_amount: text(money.net),
      tax_amount: text(money.tax),
      currency,
      exemption,
      reverse_charge: reverse,
      components,
      calculated_at: now.toISOString(),
    },
  };
}

/** §8.4 shipping tax. */
function shippingTax(
  ctx: Context,
  lineResults: { line: EngineLine; decision: Decision; money: Money }[],
): LineOut | null {
  const { shipping, config, decimals } = ctx.input;
  if (!shipping || shipping.total === 0n) return null;
  const single = () => {
    const decision = determineScheme(ctx, shipping.taxClass, true);
    const money = lineTax(ctx, shipping.total, shipping.taxClass.id, decision);
    return buildOutput(ctx, 'shipping', shipping.taxClass, decision, money, null, null);
  };
  if (config.shipping_mode === 'tax_class') return single();

  // weighted_by_lines: group the shippable lines by (scheme, rate, class).
  type Group = { decision: Decision; taxClass: ClassInfo; weight: bigint };
  const groups = new Map<string, Group>();
  for (const { line, decision, money } of lineResults) {
    if (!line.isShippingRequired) continue;
    const key = `${decision.scheme}|${money.rate.toString()}|${line.taxClass.id ?? ''}|${decision.country}`;
    const existing = groups.get(key);
    if (existing) existing.weight += money.net;
    else groups.set(key, { decision, taxClass: line.taxClass, weight: money.net });
  }
  const list = [...groups.values()];
  const totalWeight = list.reduce((acc, group) => acc + group.weight, 0n);
  if (list.length === 0 || totalWeight === 0n) return single();
  const portions = allocate(
    shipping.total,
    list.map((group) => group.weight),
    decimals,
  );
  const parts = list.map((group, index) => ({
    group,
    money: lineTax(ctx, portions[index] ?? 0n, group.taxClass.id, group.decision),
  }));
  const net = parts.reduce((acc, part) => acc + part.money.net, 0n);
  const tax = parts.reduce((acc, part) => acc + part.money.tax, 0n);
  const gross = parts.reduce((acc, part) => acc + part.money.gross, 0n);
  const effective = net > 0n ? divRoundHalfUp(tax * HUNDRED_PERCENT, net) : 0n;
  const largest = parts.reduce((best, part) =>
    part.group.weight > best.group.weight ? part : best,
  );
  const components = parts.map((part) => ({
    rate: formatRate(part.money.rate),
    taxable_amount: formatDecimal(part.money.net, decimals),
    tax_amount: formatDecimal(part.money.tax, decimals),
    tax_class_id: part.group.taxClass.id,
  }));
  return buildOutput(
    ctx,
    'shipping',
    shipping.taxClass,
    largest.group.decision,
    { net, gross, tax, rate: effective },
    null,
    components,
  );
}

/** §8.5 `flat_rates`: lines, shipping, totals and the summary per (scheme, country, rate). */
export function calculateFlatRates(input: EngineInput): TaxResult {
  const ctx = new Context(input);
  ctx.note('config', { ...input.config, address: input.address, tax_point: input.taxPoint });
  const results = input.lines.map((line) => {
    const decision = determineScheme(ctx, line.taxClass);
    const money = lineTax(ctx, line.total, line.taxClass.id, decision);
    ctx.note('scheme', {
      line: line.id,
      scheme: decision.scheme,
      rate: formatRate(decision.rate),
      country: decision.country,
    });
    return { line, decision, money };
  });
  const lines = results.map(({ line, decision, money }) =>
    buildOutput(ctx, line.id, line.taxClass, decision, money, line.quantity, null),
  );
  const shipping = shippingTax(ctx, results);
  const all = shipping ? [...lines, shipping] : lines;
  const sum = (key: 'total_net' | 'tax_amount' | 'total_gross') =>
    all.reduce((acc, row) => acc + parseDecimal(row[key]), 0n);
  const summary = new Map<
    string,
    { scheme: Scheme; country: string; rate: string; taxable: bigint; tax: bigint }
  >();
  for (const row of all) {
    const key = `${row.tax_scheme}|${row.tax_country}|${row.tax_rate}`;
    const entry = summary.get(key) ?? {
      scheme: row.tax_scheme,
      country: row.tax_country,
      rate: row.tax_rate,
      taxable: 0n,
      tax: 0n,
    };
    entry.taxable += parseDecimal(row.total_net);
    entry.tax += parseDecimal(row.tax_amount);
    summary.set(key, entry);
  }
  const places = input.decimals;
  return {
    status: 'ok',
    source: input.source,
    is_estimate: input.isEstimate,
    currency: input.currency,
    lines,
    shipping,
    totals: {
      net: formatDecimal(sum('total_net'), places),
      tax: formatDecimal(sum('tax_amount'), places),
      gross: formatDecimal(sum('total_gross'), places),
    },
    summary: [...summary.values()].map((entry) => ({
      scheme: entry.scheme,
      country: entry.country,
      rate: entry.rate,
      taxable: formatDecimal(entry.taxable, places),
      tax: formatDecimal(entry.tax, places),
    })),
    warnings: ctx.warnings,
    trace: input.trace ? ctx.steps : null,
  };
}

/** §8.10: gross, net and the displayed price of one amount (display only, never a tax app). */
export function estimateDisplayPrice(
  input: Omit<EngineInput, 'lines' | 'shipping' | 'source' | 'isEstimate' | 'trace' | 'now'>,
  taxClass: ClassInfo,
  amount: bigint,
) {
  const ctx = new Context({
    ...input,
    lines: [],
    shipping: null,
    source: 'flat_rates',
    isEstimate: true,
    trace: false,
    now: new Date(0),
  });
  const decision = determineScheme(ctx, taxClass);
  const money = lineTax(ctx, amount, taxClass.id, decision);
  const text = (units: bigint) => formatDecimal(units, input.decimals);
  return {
    gross: text(money.gross),
    net: text(money.net),
    display: text(input.config.display_gross ? money.gross : money.net),
    tax_rate: formatRate(money.rate),
    is_estimate: true,
  };
}
