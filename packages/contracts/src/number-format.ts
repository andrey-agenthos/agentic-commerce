// F05 §5.1.2 number formats: validation and rendering. Pure, so the API (`store_settings.update`,
// `store_settings.preview_number`), the dashboard preview and F18's allocator share one reading of
// a format. F18 owns the sequences; this file only knows how a number looks.

export const NUMBER_FORMAT_KINDS = [
  'order',
  'draft_order',
  'invoice',
  'credit_note',
  'return',
  'fulfillment',
] as const;
export type NumberFormatKindName = (typeof NUMBER_FORMAT_KINDS)[number];

export const NUMBER_RESETS = ['never', 'yearly', 'monthly', 'per_order'] as const;
export const NUMBER_SCOPES = ['environment', 'channel', 'order'] as const;

export type NumberFormatInput = {
  format: string;
  start: number;
  reset: (typeof NUMBER_RESETS)[number];
  scope: (typeof NUMBER_SCOPES)[number];
};

/** Longest rendered number (§5.1.2). */
export const MAX_RENDERED_NUMBER_LENGTH = 32;
const LITERAL = /^[A-Za-z0-9\-_/#.]*$/;
const TOKEN = /\{([a-z_]+)(?::(\d+))?\}/g;
/** Only these kinds hang below a parent order number. */
const ORDER_NUMBER_KINDS: readonly NumberFormatKindName[] = [
  'fulfillment',
  'return',
  'credit_note',
];

export type NumberFormatProblem = {
  code: 'NUMBER_FORMAT_INVALID' | 'NUMBER_FORMAT_NOT_UNIQUE';
  /** Machine-readable reason in `details.reason`. */
  reason: string;
};

type Part =
  { kind: 'literal'; text: string } | { kind: 'token'; name: string; width: number | undefined };

/** Splits a format into literals and tokens, or returns why it is not a format. */
function parse(format: string): { parts: Part[] } | { problem: string } {
  const parts: Part[] = [];
  let last = 0;
  for (const match of format.matchAll(TOKEN)) {
    const literal = format.slice(last, match.index);
    if (!LITERAL.test(literal)) return { problem: 'invalid_literal' };
    if (literal) parts.push({ kind: 'literal', text: literal });
    const name = match[1] as string;
    const width = match[2] === undefined ? undefined : Number(match[2]);
    if (width !== undefined && name !== 'seq') return { problem: 'unknown_token' };
    if (width !== undefined && (width < 1 || width > 12)) return { problem: 'invalid_padding' };
    if (!['seq', 'yyyy', 'yy', 'mm', 'dd', 'channel_code', 'order_number'].includes(name)) {
      return { problem: 'unknown_token' };
    }
    parts.push({ kind: 'token', name, width });
    last = (match.index ?? 0) + match[0].length;
  }
  const tail = format.slice(last);
  // A stray brace is a malformed token, not a literal.
  if (!LITERAL.test(tail)) return { problem: 'invalid_literal' };
  if (tail) parts.push({ kind: 'literal', text: tail });
  return { parts };
}

export type NumberContext = {
  seq: number;
  at: Date;
  /** IANA zone of the store: date tokens are read in it (§5.1.2). */
  timeZone: string;
  channelCode?: string;
  orderNumber?: string;
};

function dateParts(at: Date, timeZone: string): { yyyy: string; mm: string; dd: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return { yyyy: get('year'), mm: get('month'), dd: get('day') };
}

/** Renders a valid format. `{channel_code}` / `{order_number}` need their value in the context. */
export function renderNumber(format: string, context: NumberContext): string {
  const parsed = parse(format);
  if ('problem' in parsed) throw new TypeError(`Invalid number format: ${parsed.problem}`);
  const date = dateParts(context.at, context.timeZone);
  return parsed.parts
    .map((part) => {
      if (part.kind === 'literal') return part.text;
      switch (part.name) {
        case 'seq':
          return String(context.seq).padStart(part.width ?? 0, '0');
        case 'yyyy':
          return date.yyyy;
        case 'yy':
          return date.yyyy.slice(-2);
        case 'mm':
          return date.mm;
        case 'dd':
          return date.dd;
        case 'channel_code':
          return context.channelCode ?? '';
        default:
          return context.orderNumber ?? '';
      }
    })
    .join('');
}

/** The tokens of a format, for callers that need to know what it depends on. */
export function numberFormatTokens(format: string): string[] {
  const parsed = parse(format);
  return 'parts' in parsed
    ? parsed.parts.flatMap((part) => (part.kind === 'token' ? [part.name] : []))
    : [];
}

/** BR-F05-04 and §5.1.2: why a format is not acceptable, or null. */
export function checkNumberFormat(
  kind: NumberFormatKindName,
  spec: NumberFormatInput,
): NumberFormatProblem | null {
  const invalid = (reason: string): NumberFormatProblem => ({
    code: 'NUMBER_FORMAT_INVALID',
    reason,
  });
  const parsed = parse(spec.format);
  if ('problem' in parsed) return invalid(parsed.problem);
  const tokens = parsed.parts.flatMap((part) => (part.kind === 'token' ? [part.name] : []));
  if (tokens.filter((name) => name === 'seq').length !== 1) return invalid('seq_exactly_once');
  if (tokens.includes('order_number') && !ORDER_NUMBER_KINDS.includes(kind)) {
    return invalid('order_number_not_allowed');
  }
  if (spec.reset === 'per_order' && spec.scope !== 'order') return invalid('per_order_needs_order');
  const hasYear = tokens.includes('yyyy') || tokens.includes('yy');
  if (spec.reset === 'yearly' && !hasYear) {
    return { code: 'NUMBER_FORMAT_NOT_UNIQUE', reason: 'yearly_needs_year' };
  }
  if (spec.reset === 'monthly' && !(hasYear && tokens.includes('mm'))) {
    return { code: 'NUMBER_FORMAT_NOT_UNIQUE', reason: 'monthly_needs_month_and_year' };
  }
  // Longest case: seq at ten digits (or its padding), a ten-character channel code and order number.
  const widest = parsed.parts
    .map((part) => {
      if (part.kind === 'literal') return part.text.length;
      if (part.name === 'seq') return Math.max(10, part.width ?? 0);
      if (part.name === 'yyyy') return 4;
      if (part.name === 'channel_code' || part.name === 'order_number') return 10;
      return 2;
    })
    .reduce((sum, width) => sum + width, 0);
  if (widest > MAX_RENDERED_NUMBER_LENGTH) return invalid('too_long');
  return null;
}

/** The sequence a number draws from (§5.1.2, F18 `order_number_sequence` key). */
export function sequenceKey(
  spec: Pick<NumberFormatInput, 'reset' | 'scope'>,
  context: { at: Date; timeZone: string; channelId?: string; orderId?: string },
): { scopeKey: string; periodKey: string } {
  const date = dateParts(context.at, context.timeZone);
  const scopeKey =
    spec.scope === 'channel'
      ? (context.channelId ?? '')
      : spec.scope === 'order'
        ? (context.orderId ?? '')
        : 'environment';
  const periodKey =
    spec.reset === 'yearly'
      ? date.yyyy
      : spec.reset === 'monthly'
        ? `${date.yyyy}-${date.mm}`
        : 'all';
  return { scopeKey, periodKey };
}
