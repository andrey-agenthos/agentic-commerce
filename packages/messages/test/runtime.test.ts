import { describe, expect, it } from 'vitest';
import {
  RenderError,
  Translator,
  parseDecimal,
  formatMoney,
  type DeferredParam,
  type MessageParams,
} from '../src/runtime/index.js';
import { defineMessage } from '../src/index.js';

const texts: Record<string, string> = {
  'orders.n_items':
    '{count, plural, one {# zamówienie} few {# zamówienia} many {# zamówień} other {# zamówienia}}',
  'orders.total': 'Razem: {amount}',
  'orders.status_line': 'Status: {status}',
  'orders.enum.payment_status.paid': 'Zapłacone',
  'orders.rich': 'Kliknij <link>tutaj</link> lub <b>wróć</b>',
  'orders.when': 'Utworzono {at}',
  'orders.many': 'Dotyczy: {names}',
  'activity.nested': 'Zmiana: {inner}',
};

function make(extra: Partial<ConstructorParameters<typeof Translator>[0]> = {}) {
  return new Translator({
    locale: 'pl',
    formattingLocale: 'de-DE',
    timeZone: 'Europe/Warsaw',
    lookup: (k) => texts[k],
    ...extra,
  });
}

describe('Translator', () => {
  it('selects plural categories of the UI language', () => {
    const t = make();
    expect(t.key('orders.n_items', { count: 1 })).toBe('1 zamówienie');
    expect(t.key('orders.n_items', { count: 3 })).toBe('3 zamówienia');
    expect(t.key('orders.n_items', { count: 5 })).toBe('5 zamówień');
  });

  it('formats money and dates with the formatting locale and time zone (AC-F26-02)', () => {
    const t = make({ locale: 'en' });
    const params: MessageParams = { amount: { kind: 'money', amount: '1249.5', currency: 'EUR' } };
    expect(t.key('orders.total', params)).toBe('Razem: 1.249,50 €');
    expect(t.key('orders.when', { at: { kind: 'datetime', value: '2026-12-02T14:05:00Z' } })).toBe(
      'Utworzono 02.12.2026, 15:05',
    );
  });

  it('renders enum refs through their label key and falls back to the code', () => {
    const t = make();
    expect(
      t.key('orders.status_line', {
        status: { kind: 'enum_ref', enum: 'orders.payment_status', value: 'paid' },
      }),
    ).toBe('Status: Zapłacone');
    expect(
      t.key('orders.status_line', {
        status: { kind: 'enum_ref', enum: 'orders.payment_status', value: 'void' },
      }),
    ).toBe('Status: void');
  });

  it('renders lists, entity refs and nested messages to depth 2', () => {
    const t = make();
    expect(
      t.key('orders.many', {
        names: {
          kind: 'list',
          items: [
            { kind: 'string', value: 'A' },
            { kind: 'entity_ref', entity_type: 'product', id: 'p1', label: 'B' },
            { kind: 'string', value: 'C' },
          ],
        },
      }),
    ).toBe('Dotyczy: A, B und C');
    const nested = {
      kind: 'message_ref',
      key: 'activity.nested',
      params: {
        inner: {
          kind: 'message_ref',
          key: 'activity.nested',
          params: {
            inner: {
              kind: 'message_ref',
              key: 'orders.total',
              params: { amount: { kind: 'string', value: 'x' } },
            },
          },
        },
      },
    } as const satisfies DeferredParam;
    expect(t.key('activity.nested', { inner: nested })).toBe('Zmiana: Zmiana: Zmiana: ');
  });

  it('renders tags as plain text, or through renderers', () => {
    const t = make();
    const rich = defineMessage({
      key: 'orders.rich',
      source: 'Click <link>here</link>',
      description: 'unused in test',
      ui_element: 'message',
      allowed_tags: ['link', 'b'],
    });
    expect(t.t(rich)).toBe('Kliknij tutaj lub wróć');
    expect(t.rich<string>(rich, {}, { link: (c) => `[${c.join('')}]` }).join('')).toBe(
      'Kliknij [tutaj] lub wróć',
    );
  });

  it('shows the compiled-in English source for a key the catalog lacks, once reported', () => {
    const missing: string[] = [];
    const t = make({ onMissing: (k) => missing.push(k) });
    const m = defineMessage({
      key: 'orders.new_thing',
      source: 'New {x}',
      description: 'unused in test',
      ui_element: 'message',
    });
    expect(t.t(m, { x: 1 })).toBe('New 1');
    expect(t.t(m, { x: 2 })).toBe('New 2');
    expect(missing).toEqual(['orders.new_thing']);
  });

  it('throws typed errors', () => {
    const t = make();
    expect(() => t.key('nope.nope.nope')).toThrow(RenderError);
    try {
      t.key('orders.total', {});
    } catch (error) {
      expect((error as RenderError).code).toBe('PLACEHOLDER_MISMATCH');
    }
    expect(() => make({ lookup: () => '{broken' }).key('a.b.c')).toThrow(RenderError);
  });
});

describe('placeholders named like tags', () => {
  it('keeps {code} a value', () => {
    const t = new Translator({
      locale: 'en',
      lookup: (k) => (k === 'a.b.c' ? 'Failed ({code})' : undefined),
    });
    expect(t.key('a.b.c', { code: 'INTERNAL' })).toBe('Failed (INTERNAL)');
  });
});

describe('parseDecimal (BR-F26-31, AC-F26-02)', () => {
  it.each([
    ['1249,5', 'de-DE', '1249.5'],
    ['1.249,50', 'de-DE', '1249.50'],
    ['1 249,50', 'pl-PL', '1249.50'],
    ['1,249.50', 'en-US', '1249.50'],
    ['-3,2', 'de', '-3.2'],
    ['abc', 'en', undefined],
    ['', 'en', undefined],
  ])('%s in %s', (input, locale, expected) => {
    expect(parseDecimal(input, { locale })).toBe(expected);
  });

  it('formats money with the locale placement', () => {
    expect(formatMoney('1249', 'PLN', { locale: 'pl-PL' }).replace(/\s/g, ' ')).toBe('1249,00 zł');
  });
});
