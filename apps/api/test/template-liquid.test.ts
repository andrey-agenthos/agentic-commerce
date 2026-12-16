import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkSyntax,
  NoRecommendations,
  renderLiquid,
  rootCause,
  TemplateAbort,
  TemplateLimitError,
  variablesOf,
  type RenderEnvironment,
} from '../src/automations/liquid.js';

/**
 * F19.9 the Liquid sandbox of message templates (§8.12.1): filters, the snippet, abort and
 * recommendations tags, the sandbox limits and static analysis. No database.
 */

const env = (overrides: Partial<RenderEnvironment> = {}): RenderEnvironment => ({
  locale: 'pl-PL',
  timezone: 'Europe/Warsaw',
  currency: 'PLN',
  now: new Date('2026-12-10T10:00:00Z'),
  snippet: (key) => Promise.resolve(key === 'footer' ? 'Bye {{ customer.first_name }}' : null),
  recommendations: new NoRecommendations(),
  ...overrides,
});

const render = (source: string, scope: Record<string, unknown> = {}, e = env()) =>
  renderLiquid(source, scope, e);

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return rootCause(error);
  }
  throw new Error('expected a failure');
}

describe('Liquid sandbox', () => {
  it('renders missing variables empty and supports default', async () => {
    expect(await render("Hi {{ customer.first_name | default: 'there' }}{{ nope.x }}!")).toBe(
      'Hi there!',
    );
  });

  it('formats money per locale and currency', async () => {
    const out = await render('{{ total | money }}|{{ total | money_without_currency }}', {
      total: '12345.5',
    });
    expect(out.replace(/\s/g, ' ')).toMatch(/^12 345,50 zł\|12 345,50$/);
    expect(await render("{{ t | money: 'EUR' }}", { t: 10 }, env({ locale: 'en-US' }))).toBe(
      '€10.00',
    );
    expect(await render('{{ v | money_amount }}', { v: { amount: '9.90', currency: 'EUR' } })).toBe(
      '9.9',
    );
  });

  it('formats dates in the recipient time zone and counts days', async () => {
    expect(await render("{{ d | date: '%d.%m.%Y %H:%M' }}", { d: '2026-12-31T23:30:00Z' })).toBe(
      '01.01.2027 00:30',
    );
    expect(await render("{{ d | date: 'long' }}", { d: '2026-12-31T12:00:00Z' })).toBe(
      '31 grudnia 2026',
    );
    expect(await render('{{ d | days_until }}', { d: '2026-12-15T08:00:00Z' })).toBe('5');
    expect(await render('{{ d | days_since }}', { d: '2026-12-01' })).toBe('9');
    expect(await render('{{ d | next_anniversary }}', { d: '1990-03-02' })).toBe('2027-03-02');
  });

  it('pluralizes with CLDR rules, masks, hashes and serialises', async () => {
    expect(
      await render("{{ 1 | pluralize: 'item', 'items' }} {{ 5 | pluralize: 'item', 'items' }}"),
    ).toBe('item items');
    expect(await render('{{ c | mask: 4 }}', { c: 'GIFT1234ABCD' })).toBe('••••••••ABCD');
    expect(await render('{{ e | hash_md5 }}', { e: ' A@b.com ' })).toBe(
      createHash('md5').update('a@b.com').digest('hex'),
    );
    expect(await render('{{ v | json }}', { v: { a: 'x"y' } })).toBe('{"a":"x\\"y"}');
    expect(await render("{{ n | first_name_or: 'there' }}", { n: '  ' })).toBe('there');
    expect(await render("{{ u | image_url: 'email_300' }}", { u: 'https://cdn.test/a.jpg' })).toBe(
      'https://cdn.test/a.jpg?preset=email_300',
    );
  });

  it('renders snippets and refuses includes', async () => {
    expect(await render("A {% snippet 'footer' %}", { customer: { first_name: 'Ana' } })).toBe(
      'A Bye Ana',
    );
    expect(await failure(render("{% snippet 'missing' %}"))).toBeInstanceOf(TemplateLimitError);
    expect(checkSyntax("{% include 'x' %}")?.message).toMatch(/not allowed/);
    expect(checkSyntax("{% render 'x' %}")?.message).toMatch(/not allowed/);
  });

  it('limits snippet nesting', async () => {
    const e = env({ snippet: () => Promise.resolve("x{% snippet 'loop' %}") });
    const error = await failure(render("{% snippet 'loop' %}", {}, e));
    expect((error as TemplateLimitError).limit).toBe('snippet_depth');
  });

  it('stops a render with abort_message', async () => {
    const error = await failure(render("{% if true %}{% abort_message 'no_stock' %}{% endif %}"));
    expect(error).toBeInstanceOf(TemplateAbort);
    expect((error as TemplateAbort).reason).toBe('no_stock');
  });

  it('caps loop iterations at 500 per render', async () => {
    const items = Array.from({ length: 300 }, (_, i) => i);
    expect((await render('{% for i in items %}.{% endfor %}', { items })).length).toBe(300);
    const error = await failure(
      render('{% for i in items %}{% endfor %}{% for i in items %}{% endfor %}', { items }),
    );
    expect((error as TemplateLimitError).limit).toBe('loops');
  });

  it('renders recommendations with the empty branch and rec parameter', async () => {
    const source =
      "{% recommendations placement:'email_cross_sell' for: order limit:2 %}[{{ product.name }} {{ product.url }}]{% empty %}none{% endrecommendations %}";
    expect(await render(source, { order: { lines: [] } })).toBe('none');
    const calls: unknown[] = [];
    const e = env({
      recommendations: {
        forMessage: (request) => {
          calls.push(request);
          return Promise.resolve([
            { id: 'p1', name: 'One', url: 'https://shop.test/p/1' },
            { id: 'p2', name: 'Two', url: 'https://shop.test/p/2' },
            { id: 'p3', name: 'Three', url: 'https://shop.test/p/3' },
          ]);
        },
      },
    });
    const out = await render(source, { order: { lines: [{ product_id: 'p9' }] } }, e);
    expect(out).toBe(
      '[One https://shop.test/p/1?rec=email_cross_sell][Two https://shop.test/p/2?rec=email_cross_sell]',
    );
    expect(calls).toEqual([
      expect.objectContaining({
        placement: 'email_cross_sell',
        for: 'order',
        contextProductIds: ['p9'],
        limit: 2,
      }),
    ]);
  });

  it('reports syntax errors with their position and unknown filters', () => {
    expect(checkSyntax('Hello {% if %}')).toMatchObject({ line: 1 });
    expect(checkSyntax('{{ x | no_such_filter }}')?.message).toMatch(/undefined filter/);
    expect(checkSyntax('{{ customer.first_name }}')).toBeNull();
  });

  it('lists the variables a template reads', () => {
    expect(
      variablesOf(
        '{{ customer.first_name }}{% for l in order.lines %}{{ l.sku }}{% endfor %}{{ links.unsubscribe_url }}',
      ),
    ).toEqual(['customer.first_name', 'links.unsubscribe_url', 'order.lines']);
  });
});
