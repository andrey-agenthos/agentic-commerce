// Variant name templates (F06 §8.13) and SKU templates (§8.14) of a product type. Pure: the
// handlers check a template against the type's selection attributes when it is saved, and the
// assignment service (F06.6) and F07's matrix generator render with these functions.

export type TemplateProblem = {
  /** `unbalanced_braces`, `empty_token`, `unknown_token`, `unknown_attribute`, `unknown_modifier`, `invalid_argument`. */
  reason: string;
  token?: string;
};

const TOKEN = /\{([^{}]*)\}/g;

/** The `{…}` tokens of a template, or the problem with its braces. */
function tokensOf(template: string): { tokens: string[] } | { problem: TemplateProblem } {
  const tokens: string[] = [];
  for (const match of template.matchAll(TOKEN)) tokens.push(match[1] ?? '');
  if (/[{}]/.test(template.replaceAll(TOKEN, ''))) {
    return { problem: { reason: 'unbalanced_braces' } };
  }
  if (tokens.some((token) => token.trim() === '')) return { problem: { reason: 'empty_token' } };
  return { tokens };
}

/** BR-F06-28: `{<slug>}` of a selection attribute, or `{sku}`. */
export function checkVariantNameTemplate(
  template: string,
  selectionSlugs: ReadonlySet<string>,
): TemplateProblem | undefined {
  const parsed = tokensOf(template);
  if ('problem' in parsed) return parsed.problem;
  for (const token of parsed.tokens) {
    if (token !== 'sku' && !selectionSlugs.has(token)) return { reason: 'unknown_token', token };
  }
  return undefined;
}

const FIXED_SKU_TOKENS = new Set(['product_slug', 'product_code', 'brand_slug']);
const MODIFIER_LIMIT = 64;

/** `digits` as an integer in 1..max, else undefined. */
function boundedInt(digits: string | undefined, max: number): number | undefined {
  if (digits === undefined || !/^\d{1,3}$/.test(digits)) return undefined;
  const value = Number(digits);
  return value >= 1 && value <= max ? value : undefined;
}

/** §8.14 grammar: tokens, arguments and the `|upper`, `|lower`, `|trunc:N` modifiers. */
export function checkSkuTemplate(
  template: string,
  selectionSlugs: ReadonlySet<string>,
): TemplateProblem | undefined {
  const parsed = tokensOf(template);
  if ('problem' in parsed) return parsed.problem;
  for (const token of parsed.tokens) {
    const [base = '', ...modifiers] = token.split('|');
    for (const modifier of modifiers) {
      if (modifier === 'upper' || modifier === 'lower') continue;
      const [name, argument] = modifier.split(':');
      if (name !== 'trunc') return { reason: 'unknown_modifier', token };
      if (boundedInt(argument, MODIFIER_LIMIT) === undefined) {
        return { reason: 'invalid_argument', token };
      }
    }
    if (FIXED_SKU_TOKENS.has(base) || base === 'seq') continue;
    const colon = base.indexOf(':');
    const head = colon === -1 ? base : base.slice(0, colon);
    const rest = colon === -1 ? undefined : base.slice(colon + 1);
    switch (head) {
      case 'seq':
        if (boundedInt(rest, 9) === undefined) return { reason: 'invalid_argument', token };
        break;
      case 'random':
        if (boundedInt(rest, 12) === undefined) return { reason: 'invalid_argument', token };
        break;
      case 'attr':
      case 'attr_code':
        if (rest === undefined || !selectionSlugs.has(rest)) {
          return { reason: 'unknown_attribute', token };
        }
        break;
      default:
        if (colon !== -1 || !selectionSlugs.has(base)) return { reason: 'unknown_token', token };
    }
  }
  return undefined;
}

const SEPARATORS = String.raw`[\s/,|·–—-]`;

/**
 * BR-F06-28: the template without the token of a removed selection attribute, together with the
 * separator that joined it to its neighbour. Null when nothing is left.
 */
export function removeNameToken(template: string, slug: string): string | null {
  const token = `{${slug}}`;
  if (!template.includes(token)) return template;
  const escaped = token.replaceAll(/[{}]/g, String.raw`\$&`);
  const before = new RegExp(`${SEPARATORS}*${escaped}`);
  const afterToken = new RegExp(`${escaped}${SEPARATORS}*`);
  const hasPredecessor = template.search(new RegExp(`\\S${SEPARATORS}*${escaped}`)) !== -1;
  const rewritten = template.replace(hasPredecessor ? before : afterToken, '').trim();
  return rewritten === '' ? null : rewritten;
}

/** The default template: the selection attributes in axis order, joined with " / ". */
export const defaultNameTemplate = (axisSlugs: readonly string[]): string =>
  axisSlugs.map((slug) => `{${slug}}`).join(' / ');

/**
 * §8.13 `variant_display_name`: `{slug}` becomes the variant's value label (already in the
 * requested locale), `{sku}` its SKU; repeated separators collapse and the result is trimmed.
 * An empty result falls back to the SKU, then "Variant <position>".
 */
export function renderVariantName(input: {
  template: string | null;
  axisSlugs: readonly string[];
  labels: Readonly<Record<string, string | undefined>>;
  sku?: string | null | undefined;
  position: number;
  fallbackLabel: (position: number) => string;
}): string {
  const template = input.template ?? defaultNameTemplate(input.axisSlugs);
  const filled = template.replaceAll(TOKEN, (_, slug: string) =>
    slug === 'sku' ? (input.sku ?? '') : (input.labels[slug] ?? ''),
  );
  const tidy = filled
    .replaceAll(new RegExp(`(?:\\s*[/,|·–—-]\\s*){2,}`, 'g'), ' / ')
    .replaceAll(new RegExp(`^${SEPARATORS}+|${SEPARATORS}+$`, 'g'), '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (tidy !== '') return tidy;
  return input.sku ? input.sku : input.fallbackLabel(input.position);
}
