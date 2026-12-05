import { describe, expect, it } from 'vitest';
import { validateSource, validateText, type MessageContext } from '../src/tooling.js';

const orders: MessageContext = {
  source_text: '{count, plural, one {# order} other {# orders}}',
  placeholders: [{ name: 'count', type: 'integer', example: 5 }],
  allowed_tags: [],
};

const codes = (result: { errors: readonly { code: string }[] }) => result.errors.map((e) => e.code);

describe('validateText (F26 §8.3)', () => {
  it('accepts a Polish translation with all four plural categories', () => {
    const r = validateText(
      orders,
      '{count, plural, one {# zamówienie} few {# zamówienia} many {# zamówień} other {# zamówienia}}',
      'pl',
    );
    expect(r.ok).toBe(true);
  });

  it('AC-F26-05: rejects a Polish plural without "many"', () => {
    const r = validateText(
      orders,
      '{count, plural, one {# zamówienie} few {# zamówienia} other {# zamówień}}',
      'pl',
    );
    expect(codes(r)).toEqual(['PLURAL_CATEGORY_MISSING']);
    expect(r.errors[0]?.detail).toMatchObject({ category: 'many' });
  });

  it('accepts one branch for a language with a single category', () => {
    expect(validateText(orders, '{count, plural, other {# 件}}', 'ja').ok).toBe(true);
    expect(validateText(orders, '{count} 件', 'ja').ok).toBe(true);
  });

  it('rejects a plural without "other"', () => {
    const r = validateText(orders, '{count, plural, one {# order}}', 'en');
    expect(codes(r)).toContain('PLURAL_CATEGORY_MISSING');
  });

  it('reports ICU syntax errors with a position', () => {
    const r = validateText(orders, '{count, plural, one {# order}', 'en');
    expect(codes(r)).toEqual(['ICU_SYNTAX_ERROR']);
    expect(r.errors[0]?.position).toBeTypeOf('number');
  });

  it('rejects missing, extra and positional placeholders', () => {
    const msg: MessageContext = {
      source_text: 'Order {order_number} from {customer_name}',
      placeholders: [
        { name: 'order_number', type: 'string', example: '#1042' },
        { name: 'customer_name', type: 'string', example: 'Anna' },
      ],
      allowed_tags: [],
    };
    const r = validateText(msg, 'Zamówienie {order_number} od {name}', 'pl');
    expect(codes(r)).toEqual(['PLACEHOLDER_MISMATCH']);
    expect(r.errors[0]?.detail).toMatchObject({ missing: ['customer_name'], extra: ['name'] });
    expect(validateText(msg, 'Zamówienie {0} od {1}', 'pl').ok).toBe(false);
  });

  it('rejects a select that became a plain argument and vice versa', () => {
    const msg: MessageContext = {
      source_text: '{kind, select, a {A} other {B}}',
      placeholders: [{ name: 'kind', type: 'select', example: 'a' }],
      allowed_tags: [],
    };
    expect(validateText(msg, '{kind}', 'de').ok).toBe(false);
    expect(validateText(msg, '{kind, select, a {A} other {B}}', 'de').ok).toBe(true);
  });

  it('allows only the listed tags, balanced', () => {
    const msg: MessageContext = {
      source_text: 'See <link>the docs</link>',
      placeholders: [],
      allowed_tags: ['link'],
    };
    expect(validateText(msg, 'Zobacz <link>dokumentację</link>', 'pl').ok).toBe(true);
    expect(codes(validateText(msg, 'Zobacz <b>dokumentację</b>', 'pl'))).toEqual([
      'TAG_NOT_ALLOWED',
    ]);
    expect(codes(validateText(msg, 'Zobacz <link>dokumentację', 'pl'))).toEqual([
      'ICU_SYNTAX_ERROR',
    ]);
  });

  it('measures the rendered length with the example values; overrides get 1.5x', () => {
    const msg: MessageContext = {
      source_text: 'Refund {count, plural, one {# item} other {# items}}',
      placeholders: [{ name: 'count', type: 'integer', example: 12 }],
      allowed_tags: [],
      max_length: 15,
    };
    // "Refund 12 items" is 15 characters.
    expect(validateText(msg, 'Refund {count, plural, one {# item} other {# items}}', 'en').ok).toBe(
      true,
    );
    const long = 'Refund all {count, plural, one {# item} other {# items}}';
    expect(codes(validateText(msg, long, 'en'))).toEqual(['TEXT_TOO_LONG']);
    expect(validateText(msg, long, 'en', { lengthFactor: 1.5 }).ok).toBe(true);
  });

  it('warns about glossary terms', () => {
    const msg: MessageContext = {
      source_text: 'Open the MCP channel',
      placeholders: [],
      allowed_tags: [],
    };
    const r = validateText(msg, 'Otwórz kanał', 'pl', {
      glossary: [
        { term: 'MCP', do_not_translate: true },
        { term: 'channel', translation: 'kanał', do_not_translate: false },
      ],
    });
    expect(r.ok).toBe(true);
    expect(r.warnings.map((w) => w.code)).toEqual(['GLOSSARY_DO_NOT_TRANSLATE']);
  });
});

const good = {
  key: 'orders.detail.refund_button',
  source: 'Refund',
  description: 'Button on the order page that opens the refund dialog.',
  ui_element: 'button',
  max_length: 20,
} as const;

describe('validateSource (F26 §8.8 item 4, BR-F26-01/07/08)', () => {
  it('accepts a complete declaration', () => {
    expect(validateSource(good).ok).toBe(true);
    expect(
      validateSource({
        key: 'orders.list.count',
        source: '{count, plural, one {# order} other {# orders}} for {customer_name}',
        description: 'Summary line above the order list.',
        ui_element: 'label',
        max_length: 60,
        placeholders: [
          { name: 'count', type: 'integer', example: 3 },
          { name: 'customer_name', type: 'string', example: 'Anna' },
        ],
      }).ok,
    ).toBe(true);
  });

  it.each([
    ['KEY_INVALID', { key: 'Orders.Detail' }],
    ['KEY_INVALID', { key: 'orders.refund' }],
    ['KEY_INVALID', { key: 'nope.detail.x' }],
    ['DESCRIPTION_TOO_SHORT', { description: 'Refund' }],
    ['MAX_LENGTH_REQUIRED', { max_length: undefined }],
    ['MAX_LENGTH_INVALID', { ui_element: 'email_subject', max_length: 120 }],
    ['ICU_SYNTAX_ERROR', { source: 'Refund {' }],
    ['PLACEHOLDER_UNDECLARED', { source: 'Refund {count}' }],
    [
      'PLACEHOLDER_NAME_INVALID',
      { source: 'Refund {0}', placeholders: [{ name: '0', type: 'string', example: 'x' }] },
    ],
    ['PLACEHOLDER_UNUSED', { placeholders: [{ name: 'count', type: 'integer', example: 1 }] }],
    [
      'PLACEHOLDER_EXAMPLE_MISSING',
      { source: 'Refund {count}', placeholders: [{ name: 'count', type: 'integer', example: '' }] },
    ],
    [
      'PLACEHOLDER_TYPE_MISMATCH',
      {
        source: '{n, plural, one {#} other {#}}',
        placeholders: [{ name: 'n', type: 'string', example: 'x' }],
      },
    ],
    ['TAG_NOT_ALLOWED', { source: 'Refund <b>now</b>' }],
    [
      'PLURAL_CATEGORY_MISSING',
      {
        source: '{n, plural, other {#}}',
        placeholders: [{ name: 'n', type: 'integer', example: 1 }],
      },
    ],
    ['TEXT_TOO_LONG', { source: 'Refund this order and everything in it', max_length: 10 }],
    ['OVERRIDE_SCOPE_INVALID', { override: 'environment' }],
  ] as const)('reports %s', (code, change) => {
    const r = validateSource({ ...good, ...change } as never);
    expect(codes(r)).toContain(code);
  });
});
