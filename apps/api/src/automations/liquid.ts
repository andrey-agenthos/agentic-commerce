import { createHash } from 'node:crypto';
import {
  analyzeSync,
  type Context,
  ForTag,
  Hash,
  Liquid,
  Tag,
  type Emitter,
  type Parser,
  type TagToken,
  type Template,
  type TopLevelToken,
  type ValueToken,
} from 'liquidjs';
import { withVoucher } from './cart-link.js';

// F19 §8.12.1: the Liquid sandbox of message templates (Shopify dialect, LiquidJS per 04 §6.3).
// No filesystem: `include`, `render` and `layout` are refused, snippets come only through
// `{% snippet 'key' %}`. Loops ≤ 500 iterations per render, render time ≤ 500 ms, output ≤ 512 KB,
// snippet nesting ≤ 5. Strict variables are off (a missing value renders empty); unknown filters
// are syntax errors.

export const LOOP_LIMIT = 500;
export const RENDER_TIMEOUT_MS = 500;
export const OUTPUT_LIMIT_BYTES = 512 * 1024;
export const SNIPPET_DEPTH_LIMIT = 5;

/** A product as the `recommendations` tag and the `product` object expose it. */
export type TemplateProduct = Record<string, unknown> & { id: string; url?: string | null };

/** F11 `recommendation.get_for_message` (§8.12.1); the stub returns nothing until F11 serves it. */
export interface RecommendationSource {
  forMessage(request: {
    placement: string;
    for: string | null;
    contextProductIds: string[];
    limit: number;
    locale: string;
  }): Promise<TemplateProduct[]>;
}
export class NoRecommendations implements RecommendationSource {
  forMessage(): Promise<TemplateProduct[]> {
    return Promise.resolve([]);
  }
}

/** What filters and tags of one render need beyond the Liquid scope. */
export type RenderEnvironment = {
  locale: string;
  /** IANA zone of the recipient (else the store's). */
  timezone: string;
  /** Currency of `money` when the value carries none. */
  currency: string | null;
  now: Date;
  /** Source of a published snippet (`kind = snippet`) in this locale, or null when unknown. */
  snippet(key: string): Promise<string | null>;
  recommendations: RecommendationSource;
  /** `t: 'key'` strings of the template (per locale); missing keys render the key. */
  translations?: Readonly<Record<string, string>>;
};

/** `{% abort_message 'reason' %}`: the message is dropped `aborted_by_template` (BR-F19-83). */
export class TemplateAbort extends Error {
  constructor(readonly reason: string) {
    super(`aborted_by_template: ${reason}`);
    this.name = 'TemplateAbort';
  }
}

/** A render that exceeded a sandbox limit (loops, nesting, output size). */
export class TemplateLimitError extends Error {
  constructor(readonly limit: 'loops' | 'snippet_depth' | 'output_size' | 'snippet_missing') {
    super(`template_limit: ${limit}`);
    this.name = 'TemplateLimitError';
  }
}

const ENV = Symbol('commerce.render_environment');
const LOOPS = 'commerce_loops';
const DEPTH = 'commerce_snippet_depth';

function environmentOf(context: Context): RenderEnvironment {
  const env = (context.globals as Record<symbol, RenderEnvironment | undefined>)[ENV];
  if (!env) throw new Error('Render environment missing.');
  return env;
}

/** The text of a scalar filter input; objects render as empty. */
function scalarText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? String(value)
    : '';
}

function countIteration(context: Context): void {
  const counter = context.getRegister<{ count: number }>(LOOPS, { count: 0 });
  counter.count += 1;
  if (counter.count > LOOP_LIMIT) throw new TemplateLimitError('loops');
}

/** A template that only counts: prepended to each loop body. */
function counterTemplate(token: TagToken): Template {
  return {
    token,
    render: (context: Context) => {
      countIteration(context);
      return '';
    },
  };
}

/** `for` with the shared iteration limit. */
class LimitedForTag extends ForTag {
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remainTokens, liquid, parser);
    this.templates.unshift(counterTemplate(token));
  }
}

class RefusedTag extends Tag {
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
    super(token, remainTokens, liquid);
    throw new Error(`tag "${token.name}" is not allowed; use {% snippet 'key' %}`);
  }
  *render(): Generator<unknown, void, unknown> {
    // Never reached: the constructor refuses the tag.
  }
}

/** `{% snippet 'key' %}`: renders a published snippet in the current scope. */
class SnippetTag extends Tag {
  readonly key: string;
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
    super(token, remainTokens, liquid);
    const quoted = this.tokenizer.readQuoted();
    if (!quoted) throw new Error(`snippet needs a quoted key: ${token.getText()}`);
    this.key = quoted.content;
  }
  *render(context: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const depth = context.getRegister<{ value: number }>(DEPTH, { value: 0 });
    if (depth.value >= SNIPPET_DEPTH_LIMIT) throw new TemplateLimitError('snippet_depth');
    const env = environmentOf(context);
    const source = (yield env.snippet(this.key)) as string | null;
    if (source === null) throw new TemplateLimitError('snippet_missing');
    const templates = this.liquid.parse(source);
    depth.value += 1;
    try {
      yield this.liquid.renderer.renderTemplates(templates, context, emitter);
    } finally {
      depth.value -= 1;
    }
  }
}

/** `{% abort_message 'reason' %}`. */
class AbortTag extends Tag {
  readonly reason: string;
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid) {
    super(token, remainTokens, liquid);
    this.reason = this.tokenizer.readQuoted()?.content ?? 'aborted';
  }
  render(): never {
    throw new TemplateAbort(this.reason);
  }
}

const RECOMMENDATION_CONTEXTS = ['order', 'checkout', 'product', 'products', 'customer'] as const;

/** Product ids of the `for:` object, excluded from the recommendations (§8.12.1). */
function contextProductIds(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  const record = value as Record<string, unknown>;
  const ids: string[] = [];
  const add = (item: unknown) => {
    if (item && typeof item === 'object') {
      const r = item as Record<string, unknown>;
      const id = r['product_id'] ?? r['id'];
      if (typeof id === 'string') ids.push(id);
    }
  };
  if (Array.isArray(value)) value.forEach(add);
  else if (Array.isArray(record['lines'])) (record['lines'] as unknown[]).forEach(add);
  else add(value);
  return ids;
}

/**
 * `{% recommendations placement:'email_cross_sell' for: order limit:4 %}…{% empty %}…{% endrecommendations %}`.
 * Each rendered product's url carries `rec=<placement>` (F11 click attribution).
 */
class RecommendationsTag extends Tag {
  readonly hash: Hash;
  readonly templates: Template[] = [];
  readonly emptyTemplates: Template[] = [];
  readonly forName: string | null;
  constructor(token: TagToken, remainTokens: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remainTokens, liquid);
    this.hash = new Hash(this.tokenizer, liquid.options.keyValueSeparator);
    const forToken = this.hash.hash['for'] as ValueToken | undefined;
    const forText = forToken ? forToken.getText().trim() : null;
    if (forText !== null && !(RECOMMENDATION_CONTEXTS as readonly string[]).includes(forText)) {
      throw new Error(`recommendations for: must be one of ${RECOMMENDATION_CONTEXTS.join(', ')}`);
    }
    this.forName = forText;
    let target = this.templates;
    const stream = parser
      .parseStream(remainTokens)
      .on('tag:empty', () => {
        target = this.emptyTemplates;
      })
      .on('tag:endrecommendations', () => {
        stream.stop();
      })
      .on('template', (template: Template) => {
        target.push(template);
      })
      .on('end', () => {
        throw new Error(`tag ${token.getText()} not closed`);
      });
    stream.start();
  }
  *render(context: Context, emitter: Emitter): Generator<unknown, void, unknown> {
    const env = environmentOf(context);
    const args = (yield this.hash.render(context)) as Record<string, unknown>;
    const placement = typeof args['placement'] === 'string' ? args['placement'] : 'default';
    const limit = Math.min(Math.max(Number(args['limit'] ?? 4) || 4, 1), 12);
    const products = (yield env.recommendations.forMessage({
      placement,
      for: this.forName,
      contextProductIds: contextProductIds(args['for']),
      limit,
      locale: env.locale,
    })) as TemplateProduct[];
    const renderer = this.liquid.renderer;
    if (products.length === 0) {
      yield renderer.renderTemplates(this.emptyTemplates, context, emitter);
      return;
    }
    const scope: Record<string, unknown> = {};
    context.push(scope);
    try {
      for (const product of products.slice(0, limit)) {
        countIteration(context);
        scope['product'] = {
          ...product,
          url: product.url ? addQuery(product.url, { rec: placement }) : product.url,
        };
        yield renderer.renderTemplates(this.templates, context, emitter);
      }
    } finally {
      context.pop();
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Filters (§8.12.1, beyond standard Liquid)

/** `this` of a filter (liquidjs `FilterImpl`). */
type FilterThis = { context: Context };

function addQuery(url: string, params: Record<string, string>): string {
  try {
    const parsed = new URL(url);
    for (const [key, value] of Object.entries(params)) {
      if (!parsed.searchParams.has(key)) parsed.searchParams.set(key, value);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

function amountAndCurrency(
  value: unknown,
  fallback: string | null,
): { amount: number; currency: string | null } | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const amount = Number(record['amount']);
    if (!Number.isFinite(amount)) return null;
    const currency = typeof record['currency'] === 'string' ? record['currency'] : fallback;
    return { amount, currency };
  }
  const amount = Number(value);
  return Number.isFinite(amount) ? { amount, currency: fallback } : null;
}

function asDate(value: unknown, now: Date): Date | null {
  if (value === 'now' || value === 'today') return now;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number') return new Date(value * 1000);
  if (typeof value === 'string' && value.trim() !== '') {
    const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

/** Midnight of `date` in `timeZone`, as an instant. */
function startOfDay(date: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsed = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000;
  return new Date(date.getTime() - elapsed - date.getUTCMilliseconds());
}

const DAY_MS = 86_400_000;

function localDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone }).format(date);
}

function daysBetween(from: Date, to: Date, timeZone: string): number {
  const a = Date.parse(`${localDay(from, timeZone)}T00:00:00Z`);
  const b = Date.parse(`${localDay(to, timeZone)}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

function pluralCategory(locale: string, count: number): Intl.LDMLPluralRule {
  try {
    return new Intl.PluralRules(locale).select(count);
  } catch {
    return count === 1 ? 'one' : 'other';
  }
}

function registerFilters(engine: Liquid, builtinDate: (...args: unknown[]) => unknown): void {
  const env = (self: FilterThis) => environmentOf(self.context);
  const money = (self: FilterThis, value: unknown, currency: unknown, display: boolean) => {
    const e = env(self);
    const parsed = amountAndCurrency(value, typeof currency === 'string' ? currency : e.currency);
    if (!parsed) return '';
    if (!parsed.currency || !display) {
      return new Intl.NumberFormat(e.locale, { minimumFractionDigits: 2 }).format(parsed.amount);
    }
    try {
      return new Intl.NumberFormat(e.locale, {
        style: 'currency',
        currency: parsed.currency,
      }).format(parsed.amount);
    } catch {
      return `${parsed.amount.toFixed(2)} ${parsed.currency}`;
    }
  };
  engine.registerFilter('money', function (this: FilterThis, value: unknown, currency?: unknown) {
    return money(this, value, currency, true);
  });
  engine.registerFilter(
    'money_without_currency',
    function (this: FilterThis, value: unknown, currency?: unknown) {
      return money(this, value, currency, false);
    },
  );
  engine.registerFilter('money_amount', (value: unknown) => {
    const parsed = amountAndCurrency(value, null);
    return parsed ? parsed.amount : '';
  });
  engine.registerFilter('date', function (this: FilterThis, value: unknown, format?: unknown) {
    const e = env(this);
    if (format === 'short' || format === 'long') {
      const date = asDate(value, e.now);
      if (!date) return value;
      return new Intl.DateTimeFormat(e.locale, {
        dateStyle: format === 'short' ? 'short' : 'long',
        timeZone: e.timezone,
      }).format(date);
    }
    const date = asDate(value, e.now);
    return builtinDate.call(this, date ? date.toISOString() : value, format, e.timezone);
  });
  engine.registerFilter('in_timezone', (value: unknown, zone: unknown) => {
    const date = asDate(value, new Date());
    if (!date || typeof zone !== 'string') return value;
    try {
      return new Intl.DateTimeFormat('sv-SE', {
        timeZone: zone,
        dateStyle: 'short',
        timeStyle: 'medium',
      }).format(date);
    } catch {
      return value;
    }
  });
  engine.registerFilter('days_until', function (this: FilterThis, value: unknown) {
    const e = env(this);
    const date = asDate(value, e.now);
    return date ? daysBetween(e.now, date, e.timezone) : '';
  });
  engine.registerFilter('days_since', function (this: FilterThis, value: unknown) {
    const e = env(this);
    const date = asDate(value, e.now);
    return date ? daysBetween(date, e.now, e.timezone) : '';
  });
  engine.registerFilter('next_anniversary', function (this: FilterThis, value: unknown) {
    const e = env(this);
    const date = asDate(value, e.now);
    if (!date) return '';
    const today = localDay(e.now, e.timezone);
    const [year] = today.split('-');
    const monthDay = date.toISOString().slice(5, 10);
    let next = `${year ?? ''}-${monthDay}`;
    if (next < today) next = `${String(Number(year) + 1)}-${monthDay}`;
    return next;
  });
  const shift = (sign: 1 | -1) =>
    function (this: FilterThis, value: unknown, days: unknown) {
      const date = asDate(value, env(this).now);
      const n = Number(days);
      if (!date || !Number.isFinite(n)) return value;
      return new Date(date.getTime() + sign * n * DAY_MS).toISOString();
    };
  engine.registerFilter('plus_days', shift(1));
  engine.registerFilter('minus_days', shift(-1));
  engine.registerFilter('start_of_day', function (this: FilterThis, value: unknown) {
    const e = env(this);
    const date = asDate(value, e.now);
    return date ? startOfDay(date, e.timezone).toISOString() : value;
  });
  engine.registerFilter('end_of_day', function (this: FilterThis, value: unknown) {
    const e = env(this);
    const date = asDate(value, e.now);
    if (!date) return value;
    // The next local midnight (36 h after this one lands on the next day across DST changes).
    const next = startOfDay(
      new Date(startOfDay(date, e.timezone).getTime() + 1.5 * DAY_MS),
      e.timezone,
    );
    return new Date(next.getTime() - 1000).toISOString();
  });
  // F09 `image_transform_preset`: the media host resizes by preset (`?preset=`).
  engine.registerFilter('image_url', (value: unknown, preset?: unknown) => {
    if (typeof value !== 'string' || value === '') return '';
    return typeof preset === 'string' ? addQuery(value, { preset }) : value;
  });
  engine.registerFilter('product_url', (value: unknown) => {
    if (value && typeof value === 'object') {
      const url = (value as Record<string, unknown>)['url'];
      return typeof url === 'string' ? url : '';
    }
    return typeof value === 'string' ? value : '';
  });
  engine.registerFilter('utm', (value: unknown, campaign?: unknown) => {
    if (typeof value !== 'string') return value;
    return typeof campaign === 'string' ? addQuery(value, { utm_campaign: campaign }) : value;
  });
  // The cart link of a visual email; a code already on it is replaced by the block's own.
  engine.registerFilter('with_voucher', (value: unknown, code?: unknown) =>
    typeof code === 'string' && code !== '' ? withVoucher(value, code) : value,
  );
  // Short links are created by the send pipeline (F19.11); rendering keeps the full URL.
  engine.registerFilter('short_link', (value: unknown) => value);
  engine.registerFilter('t', function (this: FilterThis, key: unknown) {
    const strings = env(this).translations ?? {};
    return typeof key === 'string' ? (strings[key] ?? key) : '';
  });
  engine.registerFilter(
    'pluralize',
    function (this: FilterThis, count: unknown, one: unknown, other: unknown) {
      const n = Number(count);
      const category = pluralCategory(env(this).locale, Number.isFinite(n) ? n : 0);
      return category === 'one' ? one : (other ?? one);
    },
  );
  engine.registerFilter('json', (value: unknown) => JSON.stringify(value ?? null));
  engine.registerFilter('truncate_words', (value: unknown, count?: unknown) => {
    if (typeof value !== 'string') return value;
    const n = Number(count ?? 15) || 15;
    const words = value.split(/\s+/).filter(Boolean);
    return words.length <= n ? value : `${words.slice(0, n).join(' ')}…`;
  });
  engine.registerFilter('first_name_or', (value: unknown, fallback?: unknown) => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text === '' ? (fallback ?? '') : text;
  });
  engine.registerFilter('percent', function (this: FilterThis, value: unknown, digits?: unknown) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return new Intl.NumberFormat(env(this).locale, {
      style: 'percent',
      maximumFractionDigits: Number(digits ?? 0) || 0,
    }).format(Math.abs(n) > 1 ? n / 100 : n);
  });
  engine.registerFilter('hash_md5', (value: unknown) =>
    createHash('md5').update(scalarText(value).trim().toLowerCase()).digest('hex'),
  );
  engine.registerFilter('mask', (value: unknown, visible?: unknown) => {
    const text = scalarText(value);
    const n = Math.max(Number(visible ?? 4) || 4, 0);
    return text.length <= n ? text : `${'•'.repeat(text.length - n)}${text.slice(-n)}`;
  });
}

// ---------------------------------------------------------------------------------------------
// Engine

const engines = new Map<string, Liquid>();

/** The sandboxed engine of one locale (month names of `date`). */
export function engineFor(locale = 'en'): Liquid {
  const cached = engines.get(locale);
  if (cached) return cached;
  const engine = new Liquid({
    strictVariables: false,
    strictFilters: true,
    ownPropertyOnly: true,
    renderLimit: RENDER_TIMEOUT_MS,
    parseLimit: 2_000_000,
    memoryLimit: 64 * 1024 * 1024,
    locale,
    cache: 200,
    // No filesystem: partials resolve nowhere (the tags are refused below as well).
    fs: {
      exists: () => Promise.resolve(false),
      existsSync: () => false,
      readFile: () => Promise.reject(new Error('no filesystem')),
      readFileSync: () => {
        throw new Error('no filesystem');
      },
      resolve: (_dir: string, file: string) => file,
    },
  });
  const builtinDate = engine.filters['date'] as unknown as (...args: unknown[]) => unknown;
  engine.registerTag('for', LimitedForTag);
  for (const name of ['include', 'render', 'layout', 'block']) engine.registerTag(name, RefusedTag);
  engine.registerTag('snippet', SnippetTag);
  engine.registerTag('abort_message', AbortTag);
  engine.registerTag('recommendations', RecommendationsTag);
  registerFilters(engine, builtinDate);
  if (engines.size > 50) engines.clear();
  engines.set(locale, engine);
  return engine;
}

export type LiquidSyntaxError = { message: string; line: number | null; column: number | null };

/** Parses `source`; the syntax error, or null. */
export function checkSyntax(source: string): LiquidSyntaxError | null {
  try {
    engineFor().parse(source);
    return null;
  } catch (error) {
    const token = (error as { token?: { getPosition?: () => [number, number] } }).token;
    const position = token?.getPosition?.();
    const message = (error as Error).message.replace(/, line:\d+, col:\d+$/, '');
    return { message, line: position?.[0] ?? null, column: position?.[1] ?? null };
  }
}

/** Dotted paths of the global variables `source` reads (`customer.first_name`, `order.lines`). */
export function variablesOf(source: string): string[] {
  let templates: Template[];
  try {
    templates = engineFor().parse(source);
  } catch {
    return [];
  }
  const analysis = analyzeSync(templates);
  const paths = new Set<string>();
  for (const variables of Object.values(analysis.globals)) {
    for (const variable of variables) {
      const segments: string[] = [];
      for (const segment of variable.segments) {
        if (typeof segment !== 'string') break;
        segments.push(segment);
      }
      if (segments.length > 0) paths.add(segments.join('.'));
    }
  }
  return [...paths].sort();
}

/** Whether `source` uses the `snippet` keys, with their names (for lint and usage). */
export function snippetsOf(source: string): string[] {
  return [...source.matchAll(/\{%-?\s*snippet\s+['"]([^'"]+)['"]/g)].map((m) => m[1] as string);
}

/** Renders one Liquid source with the sandbox limits. Throws TemplateAbort / TemplateLimitError / Liquid errors. */
export async function renderLiquid(
  source: string,
  scope: Record<string, unknown>,
  env: RenderEnvironment,
): Promise<string> {
  if (!source.includes('{')) return source;
  const engine = engineFor(env.locale);
  const globals: Record<string | symbol, unknown> = { ...scope, [ENV]: env };
  const output = (await engine.parseAndRender(source, {}, { globals })) as string;
  if (Buffer.byteLength(output) > OUTPUT_LIMIT_BYTES) throw new TemplateLimitError('output_size');
  return output;
}

/** The original cause of a Liquid render error (abort, limit) or the error itself. */
export function rootCause(error: unknown): unknown {
  let current = error;
  for (let i = 0; i < 10; i++) {
    const next = (current as { originalError?: unknown } | null)?.originalError;
    if (!next) return current;
    current = next;
  }
  return current;
}
