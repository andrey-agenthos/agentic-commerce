import { describe, expect, it } from 'vitest';
import { renderUrlTemplate, validateUrlTemplate } from '../src/url-templates.js';

const prod = { production: true };

describe('validateUrlTemplate', () => {
  it('accepts the spec examples', () => {
    expect(validateUrlTemplate('product', '{base_url}/{locale}/p/{product_slug}', prod)).toBeNull();
    expect(
      validateUrlTemplate(
        'password_reset',
        '{storefront_url}/reset?token={token}&email={email}',
        prod,
      ),
    ).toBeNull();
  });

  it('rejects unknown placeholders and ones of another key (AC-F05-25)', () => {
    expect(validateUrlTemplate('product', '{base_url}/p/{slug}', prod)).toEqual({
      code: 'URL_TEMPLATE_UNKNOWN_PLACEHOLDER',
      placeholder: 'slug',
    });
    expect(validateUrlTemplate('cart', '{base_url}/{token}', prod)?.code).toBe(
      'URL_TEMPLATE_UNKNOWN_PLACEHOLDER',
    );
  });

  it('rejects broken syntax and non-absolute or insecure results', () => {
    expect(validateUrlTemplate('cart', '{base_url/cart', prod)?.code).toBe('URL_TEMPLATE_SYNTAX');
    expect(validateUrlTemplate('cart', '{base_url}/cart}', prod)?.code).toBe('URL_TEMPLATE_SYNTAX');
    expect(validateUrlTemplate('cart', '/cart', prod)?.code).toBe('URL_TEMPLATE_INVALID');
    expect(validateUrlTemplate('cart', 'http://shop.example.com/cart', prod)?.code).toBe(
      'URL_TEMPLATE_INVALID',
    );
    expect(
      validateUrlTemplate('cart', 'http://shop.example.com/cart', { production: false }),
    ).toBeNull();
    expect(validateUrlTemplate('cart', 'http://localhost:3000/cart', prod)).toBeNull();
  });

  it('treats doubled braces as literals', () => {
    expect(validateUrlTemplate('cart', '{base_url}/cart?x={{y}}', prod)).toBeNull();
  });
});

describe('renderUrlTemplate', () => {
  const context = { baseUrl: 'https://shop.example.pl', channelSlug: 'pl', locale: 'pl-PL' };

  it('percent-encodes values but not the base URL, and lowercases the locale', () => {
    const result = renderUrlTemplate(
      'order_status',
      '{base_url}/{locale}/{locale_short}/o/{order_token}',
      { ...context, values: { order_token: 'a b/ć' } },
      prod,
    );
    expect(result).toEqual({
      ok: true,
      url: 'https://shop.example.pl/pl-pl/pl/o/a%20b%2F%C4%87',
    });
  });

  it('encodes category path segments individually', () => {
    const result = renderUrlTemplate(
      'category',
      '{base_url}/c/{category_path}',
      { ...context, values: { category_path: 'men/t shirts' } },
      prod,
    );
    expect(result).toEqual({ ok: true, url: 'https://shop.example.pl/c/men/t%20shirts' });
  });

  it('reports a value that was not given', () => {
    expect(renderUrlTemplate('search', '{base_url}/s?q={query}', context, prod)).toEqual({
      ok: false,
      problem: { code: 'URL_TEMPLATE_VALUE_MISSING', name: 'query' },
    });
  });
});
