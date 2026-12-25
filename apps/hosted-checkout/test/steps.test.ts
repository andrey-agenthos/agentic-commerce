import { describe, expect, it } from 'vitest';
import { chooseOnlyMethod } from '../src/lib/delivery';
import { imageAtWidth } from '../src/lib/images';
import { CallFailed, type Call } from '../src/lib/payment';
import { openSection } from '../src/lib/steps';
import { contrast, softText, themeStyle } from '../src/lib/theme';

type Section = Parameters<typeof openSection>[0];

describe('open_section (§8.4)', () => {
  const ready = {
    email: 'mia@example.com',
    customer: null,
    requires_shipping: true,
    shipping_address: {},
    delivery: { is_valid: true },
    problems: [],
  } as unknown as Section;
  it.each<[string, object, string]>([
    ['nobody to write to', { email: null }, 'contact'],
    ['a signed-in customer', { email: null, customer: { id: 'cus_1' } }, 'payment'],
    [
      'a customer without an email',
      { email: null, customer: { id: 'cus_1' }, problems: [{ code: 'EMAIL_REQUIRED' }] },
      'contact',
    ],
    ['no address', { shipping_address: null }, 'delivery'],
    ['a method that is gone', { delivery: { is_valid: false } }, 'delivery'],
    [
      'an address F15 refuses',
      { problems: [{ code: 'PHONE_REQUIRED', severity: 'blocking' }] },
      'delivery',
    ],
    ['nothing to ship', { requires_shipping: false, shipping_address: null }, 'payment'],
    ['all entered', {}, 'payment'],
  ])('%s', (_name, change, section) => {
    expect(openSection({ ...ready, ...change })).toBe(section);
  });
});

describe('the only delivery method (AC-F30-22)', () => {
  const option = { id: 'dm_1', requires_phone: false, is_selected: false };
  async function chosen(options: object[], phone: string | null = null) {
    const posted: unknown[] = [];
    const call: Call = <T>(method: string, _path: string, body: unknown) => {
      if (method === 'POST') posted.push(body);
      return Promise.resolve({ options } as T);
    };
    await chooseOnlyMethod(call, '/checkout/chk_1', phone);
    return posted;
  }

  it('is chosen, with the phone when it needs one', async () => {
    expect(await chosen([option])).toEqual([{ option_id: 'dm_1' }]);
    expect(await chosen([{ ...option, requires_phone: true }], '+38765111222')).toEqual([
      { option_id: 'dm_1', phone: '+38765111222' },
    ]);
  });

  it('is left to the shopper with several, without its phone, or when the call fails', async () => {
    expect(await chosen([option, { ...option, id: 'dm_2' }])).toEqual([]);
    expect(await chosen([{ ...option, requires_phone: true }])).toEqual([]);
    expect(await chosen([{ ...option, is_selected: true }])).toEqual([]);
    const failing: Call = () => Promise.reject(new CallFailed('NOT_FOUND'));
    await expect(chooseOnlyMethod(failing, '/checkout/chk_1', null)).resolves.toBeUndefined();
  });
});

describe('look (§8.8)', () => {
  it('asks F09 for small pictures', () => {
    expect(imageAtWidth('https://m.test/tok/i/ast_1a/r2/pdp_main/klupa.jpg', 160)).toBe(
      'https://m.test/tok/i/ast_1a/r2/f_auto,q_auto,w_160/klupa.jpg',
    );
    expect(imageAtWidth('https://cdn.test/a.jpg', 160)).toBe('https://cdn.test/a.jpg');
  });

  it('keeps secondary text on the header readable', () => {
    for (const [text, header] of [
      ['#f3f3f1', '#0d0e10'],
      ['#111827', '#f5f5f6'],
      ['#767676', '#ffffff'],
    ] as const) {
      expect(contrast(softText(text, header), header)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives Barlow its condensed headings', () => {
    const theme = {
      colors: { header: '#0d0e10', header_text: '#ffffff' },
      corner_style: 'rounded',
      header_alignment: 'left',
      logo_asset_id: null,
      logo_height_px: 32,
    };
    expect(themeStyle({ ...theme, font: 'barlow' })).toMatchObject({
      '--hc-header': '#0d0e10',
      '--hc-heading-case': 'uppercase',
    });
    expect(themeStyle({ ...theme, font: 'lora' })).not.toHaveProperty('--hc-heading-case');
  });
});
