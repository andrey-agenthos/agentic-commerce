// F05 §5.2.1 channel URL templates: the keys, the placeholders each key allows, validation and
// rendering. Pure, so the API, the dashboard preview and consumers (F14/F15/F19) share one
// implementation.

export const URL_TEMPLATE_KEYS = [
  'product',
  'variant',
  'category',
  'collection',
  'page',
  'cart',
  'cart_recovery',
  'checkout',
  'account_confirmation',
  'password_reset',
  'password_set',
  'email_change_confirmation',
  'magic_link',
  'order_status',
  'order_payment',
  'return_request',
  'review_request',
  'wishlist_shared',
  'unsubscribe',
  'gift_card',
  'referral',
  'loyalty',
  'search',
] as const;
export type UrlTemplateKey = (typeof URL_TEMPLATE_KEYS)[number];

export const MAX_URL_TEMPLATE_LENGTH = 2048;

/** Allowed in every template. `storefront_url` is the alias of `base_url`. */
const COMMON = ['base_url', 'storefront_url', 'locale', 'locale_short', 'channel_slug'] as const;

/** Placeholders a key allows beyond the common ones. */
const EXTRA: Record<UrlTemplateKey, readonly string[]> = {
  product: ['product_slug', 'product_id'],
  variant: ['product_slug', 'product_id', 'variant_id', 'variant_sku'],
  category: ['category_slug', 'category_path'],
  collection: ['collection_slug'],
  page: ['page_slug'],
  cart: [],
  cart_recovery: ['recovery_token'],
  checkout: ['checkout_id'],
  account_confirmation: ['token', 'email'],
  password_reset: ['token', 'email'],
  password_set: ['token', 'email'],
  email_change_confirmation: ['token'],
  magic_link: ['token'],
  order_status: ['order_token', 'order_number'],
  order_payment: ['order_token', 'order_number'],
  return_request: ['order_token', 'order_number'],
  review_request: ['product_slug', 'product_id', 'order_token', 'order_number'],
  wishlist_shared: ['wishlist_token'],
  unsubscribe: ['token'],
  gift_card: ['gift_card_code'],
  referral: ['referral_code'],
  loyalty: [],
  search: ['query'],
};

export function allowedPlaceholders(key: UrlTemplateKey): readonly string[] {
  return [...COMMON, ...EXTRA[key]];
}

export function isUrlTemplateKey(key: string): key is UrlTemplateKey {
  return (URL_TEMPLATE_KEYS as readonly string[]).includes(key);
}

type Token = { kind: 'text'; text: string } | { kind: 'placeholder'; name: string };

export type TemplateProblem =
  | { code: 'URL_TEMPLATE_UNKNOWN_PLACEHOLDER'; placeholder: string }
  | { code: 'URL_TEMPLATE_SYNTAX'; reason: string }
  | { code: 'URL_TEMPLATE_INVALID'; reason: string };

/** Splits a template into text and `{placeholder}` tokens; `{{` and `}}` are literal braces. */
function tokenize(template: string): Token[] | TemplateProblem {
  const tokens: Token[] = [];
  let text = '';
  for (let i = 0; i < template.length; i += 1) {
    const char = template[i] as string;
    const next = template[i + 1];
    if (char === '{' && next === '{') {
      text += '{';
      i += 1;
    } else if (char === '}' && next === '}') {
      text += '}';
      i += 1;
    } else if (char === '{') {
      const end = template.indexOf('}', i + 1);
      const name = end === -1 ? '' : template.slice(i + 1, end);
      if (end === -1 || !/^[a-z][a-z0-9_]*$/.test(name)) {
        return { code: 'URL_TEMPLATE_SYNTAX', reason: 'unclosed_or_malformed_placeholder' };
      }
      if (text !== '') tokens.push({ kind: 'text', text });
      text = '';
      tokens.push({ kind: 'placeholder', name });
      i = end;
    } else if (char === '}') {
      return { code: 'URL_TEMPLATE_SYNTAX', reason: 'unmatched_closing_brace' };
    } else {
      text += char;
    }
  }
  if (text !== '') tokens.push({ kind: 'text', text });
  return tokens;
}

const SAMPLE_VALUES: Record<string, string> = {
  base_url: 'https://shop.example.com',
  locale: 'en-us',
  locale_short: 'en',
  channel_slug: 'main',
  product_slug: 'sample-product',
  product_id: 'prd_sample',
  variant_id: 'var_sample',
  variant_sku: 'SKU-1',
  category_slug: 'sample-category',
  category_path: 'parent/child',
  collection_slug: 'sample-collection',
  page_slug: 'sample-page',
  recovery_token: 'token',
  checkout_id: 'chk_sample',
  token: 'token',
  email: 'shopper@example.com',
  order_token: 'order-token',
  order_number: '1001',
  wishlist_token: 'wishlist-token',
  gift_card_code: 'GIFT-CODE',
  referral_code: 'REF-CODE',
  query: 'search terms',
};

export type RenderOptions = {
  /** `http://` is accepted in non-production environments and for localhost. */
  production: boolean;
};

/** RFC 3986 component encoding. */
function encodeComponent(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function render(
  tokens: readonly Token[],
  values: Readonly<Record<string, string>>,
): { url: string } | { missing: string } {
  let url = '';
  for (const token of tokens) {
    if (token.kind === 'text') {
      url += token.text;
      continue;
    }
    const name = token.name === 'storefront_url' ? 'base_url' : token.name;
    const value = values[name];
    if (value === undefined) return { missing: token.name };
    if (name === 'base_url') url += value;
    else if (name === 'category_path') url += value.split('/').map(encodeComponent).join('/');
    else url += encodeComponent(value);
  }
  return { url };
}

function checkAbsolute(url: string, options: RenderOptions): TemplateProblem | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { code: 'URL_TEMPLATE_INVALID', reason: 'not_absolute' };
  }
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol === 'https:') return null;
  if (parsed.protocol === 'http:' && (!options.production || local)) return null;
  return { code: 'URL_TEMPLATE_INVALID', reason: 'must_be_https' };
}

/**
 * Validates one template of `key` (BR-F05-21, AC-F05-25): known placeholders only, and the
 * template rendered with sample values must parse as an absolute https URL.
 */
export function validateUrlTemplate(
  key: UrlTemplateKey,
  template: string,
  options: RenderOptions,
): TemplateProblem | null {
  if (template.length === 0 || template.length > MAX_URL_TEMPLATE_LENGTH) {
    return { code: 'URL_TEMPLATE_INVALID', reason: 'length' };
  }
  const tokens = tokenize(template);
  if (!Array.isArray(tokens)) return tokens;
  const allowed = allowedPlaceholders(key);
  for (const token of tokens) {
    if (token.kind === 'placeholder' && !allowed.includes(token.name)) {
      return { code: 'URL_TEMPLATE_UNKNOWN_PLACEHOLDER', placeholder: token.name };
    }
  }
  const rendered = render(tokens, SAMPLE_VALUES);
  if ('missing' in rendered) return { code: 'URL_TEMPLATE_INVALID', reason: 'missing_value' };
  return checkAbsolute(rendered.url, options);
}

export type RenderResult =
  | { ok: true; url: string }
  | { ok: false; problem: TemplateProblem | { code: 'URL_TEMPLATE_VALUE_MISSING'; name: string } };

/** Renders a template with real values; `{base_url}` and `{locale}` come from `context`. */
export function renderUrlTemplate(
  key: UrlTemplateKey,
  template: string,
  context: {
    baseUrl: string | null;
    channelSlug: string;
    locale?: string | undefined;
    values?: Readonly<Record<string, string>> | undefined;
  },
  options: RenderOptions,
): RenderResult {
  const problem = validateUrlTemplate(key, template, options);
  if (problem) return { ok: false, problem };
  const tokens = tokenize(template) as Token[];
  const locale = (context.locale ?? '').toLowerCase();
  const values: Record<string, string> = { ...(context.values ?? {}) };
  if (context.baseUrl !== null) values['base_url'] = context.baseUrl;
  values['channel_slug'] = context.channelSlug;
  if (locale !== '') {
    values['locale'] = locale;
    values['locale_short'] = locale.split('-')[0] as string;
  }
  const rendered = render(tokens, values);
  if ('missing' in rendered) {
    return { ok: false, problem: { code: 'URL_TEMPLATE_VALUE_MISSING', name: rendered.missing } };
  }
  const absolute = checkAbsolute(rendered.url, options);
  return absolute ? { ok: false, problem: absolute } : { ok: true, url: rendered.url };
}
