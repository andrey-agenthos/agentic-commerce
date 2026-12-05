import { ApiError, encodePublicId, type ErrorItem } from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import type { FileAssetInfo, AttributeAssets } from '../src/attributes/ports.js';
import { UnverifiedAssets } from '../src/attributes/ports.js';
import { parseInputConfig, unitIssue } from '../src/attributes/rules.js';
import { canonical, decimal, toFixed } from '../src/attributes/validation/decimal.js';
import { sanitizeInline } from '../src/attributes/validation/sanitize.js';
import { convert, displayUnitFor, toBase } from '../src/attributes/validation/units.js';
import {
  unwrapEnvelope,
  validateOwnedValue,
  type ValidationAttribute,
  type ValidationContext,
} from '../src/attributes/validation/validate.js';

/**
 * F06.2: the decimal and unit arithmetic, the rich text sanitizer and the §8.2 validator for the
 * free-value types (AC-F06-11 to 14, 17 (key), 19). The database side is in attribute-free-values.
 */

const uuid = '0192f0a2-0000-7000-8000-000000000001';
const attributeId = '0192f0a2-0000-7000-8000-0000000000aa';

function attribute(
  type: ValidationAttribute['input_type'],
  config: Record<string, unknown> = {},
  more: Partial<ValidationAttribute> = {},
): ValidationAttribute {
  const parsed = parseInputConfig(type, config);
  if ('issues' in parsed) throw new Error(JSON.stringify(parsed.issues));
  return {
    id: attributeId,
    slug: `attr-${type}`,
    input_type: type,
    input_config: parsed.config,
    unit_system: 'none',
    unit: null,
    unit_label: null,
    is_unique: false,
    visible_in_storefront: true,
    ...more,
  };
}

class FakeAssets implements AttributeAssets {
  private readonly stub = new UnverifiedAssets();
  constructor(private readonly files: Record<string, Partial<FileAssetInfo>> = {}) {}
  lookup() {
    return this.stub.lookup();
  }
  recordUsage() {
    return this.stub.recordUsage();
  }
  recordFileUsage() {
    return this.stub.recordFileUsage();
  }
  importFromUrl() {
    return this.stub.importFromUrl();
  }
  lookupFile(id: string): Promise<FileAssetInfo | null> {
    const file = this.files[id];
    return Promise.resolve(
      file
        ? {
            id,
            status: 'ready',
            mimeType: 'application/pdf',
            bytes: 1000,
            filename: 'size-chart.pdf',
            kind: 'document',
            isPrivate: false,
            ...file,
          }
        : null,
    );
  }
}

const store = {
  timezone: () => Promise.resolve('Europe/Sarajevo'),
  now: () => new Date('2026-03-31T22:30:00Z'), // already April 1st in Sarajevo
};

function context(
  attr: ValidationAttribute,
  assets: AttributeAssets = new FakeAssets(),
): ValidationContext {
  return { attribute: attr, field: `attributes[0].${attr.input_type}`, assets, store };
}

/** The first error item of a promise that must reject with an ApiError. */
async function firstError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    return (error as ApiError).items[0] as ErrorItem;
  }
  throw new Error('expected the promise to reject');
}

describe('decimal arithmetic', () => {
  it('keeps exact digits', () => {
    expect(canonical(decimal('15.60'))).toBe('15.6');
    expect(toFixed(decimal('2'), 3)).toBe('2.000');
    expect(canonical(decimal('1e-7'))).toBe('0.0000001');
    expect(canonical(decimal('-0.0'))).toBe('0');
  });
});

describe('units (§5.13.7)', () => {
  it('converts 39.6 cm to 15.6 in and 15.6 in to 396.24 mm', () => {
    expect(canonical(convert(decimal('39.6'), 'length', 'cm', 'in', 1))).toBe('15.6');
    expect(canonical(toBase(decimal('15.6'), 'length', 'in'))).toBe('396.24');
  });
  it('treats 1 l and 1000 ml as the same axis value', () => {
    expect(canonical(toBase(decimal('1'), 'volume', 'l'))).toBe(
      canonical(toBase(decimal('1000'), 'volume', 'ml')),
    );
  });
  it('converts temperatures with the affine formulas', () => {
    expect(canonical(convert(decimal('212'), 'temperature', 'f', 'c', 2))).toBe('100');
    expect(canonical(convert(decimal('0'), 'temperature', 'c', 'k', 2))).toBe('273.15');
    expect(canonical(toBase(decimal('32'), 'temperature', 'f'))).toBe('0');
  });
  it('picks the display unit for a metric or imperial storefront', () => {
    expect(displayUnitFor('length', decimal('396.24'), 'metric')).toBe('cm');
    expect(displayUnitFor('length', decimal('396.24'), 'imperial')).toBe('ft');
    expect(canonical(convert(decimal('15.6'), 'length', 'in', 'cm', 1))).toBe('39.6');
    expect(displayUnitFor('weight', decimal('500'), 'metric')).toBe('g');
  });
  it('checks the unit rules of an attribute', () => {
    const base = { input_type: 'numeric' as const, input_config: {} };
    expect(
      unitIssue({ ...base, unit_system: 'length', unit: 'in', unit_label: null }),
    ).toBeUndefined();
    expect(
      unitIssue({ ...base, unit_system: 'length', unit: 'kg', unit_label: null })?.reason,
    ).toBe('unknown_unit');
    expect(
      unitIssue({ ...base, unit_system: 'length', unit: null, unit_label: null })?.reason,
    ).toBe('unit_required');
    expect(
      unitIssue({ ...base, unit_system: 'custom', unit: null, unit_label: null })?.reason,
    ).toBe('unit_label_required');
    expect(
      unitIssue({
        ...base,
        input_type: 'plain_text',
        unit_system: 'length',
        unit: 'in',
        unit_label: null,
      })?.reason,
    ).toBe('unit_not_applicable');
  });
});

describe('input_config schemas (§5.13)', () => {
  it('fills defaults and rejects unknown keys', () => {
    expect(parseInputConfig('plain_text', {})).toMatchObject({
      config: { min_length: 0, max_length: 255, multiline: false, trim: true, transform: 'none' },
    });
    expect(parseInputConfig('plain_text', { colour: 'x' })).toEqual({
      issues: [{ field: 'input_config.colour', reason: 'unknown_key' }],
    });
  });
  it('refuses a pattern RE2 would not accept', () => {
    const result = parseInputConfig('plain_text', { regex: '(?=a)b' });
    expect('issues' in result && result.issues[0]).toEqual({
      field: 'input_config.regex',
      reason: 'lookaround_not_supported',
    });
    expect('issues' in parseInputConfig('plain_text', { regex: '(a+)+$' })).toBe(true);
  });
  it('makes integer_only imply no decimals', () => {
    expect(parseInputConfig('numeric', { integer_only: true, decimal_places: 3 })).toMatchObject({
      config: { decimal_places: 0 },
    });
  });
  it('checks bounds', () => {
    expect('issues' in parseInputConfig('numeric', { min: '10', max: '5' })).toBe(true);
    expect('issues' in parseInputConfig('date', { min_date: 'tomorrow' })).toBe(true);
    expect(
      'issues' in parseInputConfig('date', { min_date: 'today-30d', max_date: '2030-01-01' }),
    ).toBe(false);
  });
});

describe('plain_text', () => {
  const code = attribute('plain_text', {
    max_length: 20,
    regex: '[A-Z0-9-]+',
    regex_message: 'Use upper-case code',
  });

  it('AC-F06-11: reports the configured message on a pattern mismatch', async () => {
    const error = await firstError(validateOwnedValue(context(code), 'abc'));
    expect(error).toMatchObject({
      code: 'VALUE_PATTERN_MISMATCH',
      message: 'Use upper-case code',
      field: 'attributes[0].plain_text',
    });
    expect(error.details?.['attribute']).toMatchObject({ slug: 'attr-plain_text' });
  });
  it('accepts a matching value and builds the label and unique key', async () => {
    const result = await validateOwnedValue(context({ ...code, is_unique: true }), '  AB-1 ');
    expect(result).toMatchObject({
      kind: 'owned',
      name: 'AB-1',
      columns: { plain_text: 'AB-1' },
      uniqueKey: 'ab-1',
    });
  });
  it('clears on empty input and enforces length and line breaks', async () => {
    const plain = attribute('plain_text', { min_length: 3, max_length: 5 });
    expect(await validateOwnedValue(context(plain), '   ')).toEqual({ kind: 'clear' });
    expect(await validateOwnedValue(context(plain), null)).toEqual({ kind: 'clear' });
    expect((await firstError(validateOwnedValue(context(plain), 'ab'))).code).toBe(
      'VALUE_TOO_SHORT',
    );
    expect((await firstError(validateOwnedValue(context(plain), 'abcdef'))).code).toBe(
      'VALUE_TOO_LONG',
    );
    const line = await firstError(validateOwnedValue(context(plain), 'ab\ncd'));
    expect(line).toMatchObject({ code: 'INVALID', details: { reason: 'line_breaks_not_allowed' } });
    const multi = attribute('plain_text', { multiline: true, transform: 'uppercase' });
    expect(await validateOwnedValue(context(multi), 'a\nb')).toMatchObject({
      columns: { plain_text: 'A\nB' },
    });
  });
  it('counts characters, not bytes, and rejects control characters', async () => {
    const plain = attribute('plain_text', { max_length: 3 });
    expect(await validateOwnedValue(context(plain), 'čćž')).toMatchObject({ kind: 'owned' });
    expect(
      (await firstError(validateOwnedValue(context(plain), 'a\u0007b'))).details?.['reason'],
    ).toBe('control_characters');
  });
  it('rejects the wrong envelope key', () => {
    expect(() => unwrapEnvelope(context(code), { numeric: '1' })).toThrow();
    expect(unwrapEnvelope(context(code), { plain_text: 'X' })).toBe('X');
  });
});

describe('numeric', () => {
  const inches = attribute(
    'numeric',
    { decimal_places: 1 },
    { unit_system: 'length', unit: 'in', slug: 'screen' },
  );

  it('AC-F06-12: converts a value entered in another unit and keeps the base value', async () => {
    const result = await validateOwnedValue(context(inches), { value: '39.6', unit: 'cm' });
    expect(result).toMatchObject({
      kind: 'owned',
      name: '15.6 in',
      columns: { numeric_value: '15.6', numeric_value_base: '396.24' },
      uniqueKey: null,
    });
  });
  it('AC-F06-13: refuses a value outside min and max with both in the details', async () => {
    const ranged = attribute('numeric', { min: '5', max: '100', decimal_places: 0 });
    const error = await firstError(validateOwnedValue(context(ranged), '120'));
    expect(error).toMatchObject({ code: 'VALUE_OUT_OF_RANGE', details: { min: '5', max: '100' } });
  });
  it('refuses too many decimals when entered directly, and foreign units', async () => {
    expect((await firstError(validateOwnedValue(context(inches), '15.55'))).code).toBe(
      'VALUE_TOO_PRECISE',
    );
    expect(
      (await firstError(validateOwnedValue(context(inches), { value: '1', unit: 'kg' }))).code,
    ).toBe('UNIT_INCOMPATIBLE');
    expect((await firstError(validateOwnedValue(context(inches), 'abc'))).details?.['reason']).toBe(
      'not_a_number',
    );
  });
  it('accepts JSON numbers and applies step and integer_only', async () => {
    const stepped = attribute('numeric', { min: '1', step: '0.5', decimal_places: 1 });
    expect(await validateOwnedValue(context(stepped), 2.5)).toMatchObject({
      columns: { numeric_value: '2.5' },
    });
    expect((await firstError(validateOwnedValue(context(stepped), '2.2'))).code).toBe(
      'VALUE_STEP_MISMATCH',
    );
    const whole = attribute('numeric', { integer_only: true });
    expect((await firstError(validateOwnedValue(context(whole), '2.5'))).code).toBe(
      'VALUE_TOO_PRECISE',
    );
  });
  it('uses the custom label and bare numbers for the name, and the base for uniqueness', async () => {
    const months = attribute(
      'numeric',
      { decimal_places: 0 },
      { unit_system: 'custom', unit_label: 'months', is_unique: true },
    );
    expect(await validateOwnedValue(context(months), '12')).toMatchObject({
      name: '12 months',
      columns: { numeric_value_base: '12' },
      uniqueKey: '12',
    });
    const litres = attribute(
      'numeric',
      { decimal_places: 3 },
      { unit_system: 'volume', unit: 'l', is_unique: true },
    );
    const a = await validateOwnedValue(context(litres), '1');
    const b = await validateOwnedValue(context(litres), { value: '1000', unit: 'ml' });
    expect(a.kind === 'owned' && a.uniqueKey).toBe(b.kind === 'owned' && b.uniqueKey);
  });
});

describe('date and date_time', () => {
  it('validates the calendar and the relative bounds in the store time zone', async () => {
    const future = attribute('date', { min_date: 'today' });
    // 22:30 UTC on 31 March is April 1st in Sarajevo.
    expect(await validateOwnedValue(context(future), '2026-04-01')).toMatchObject({
      columns: { date_value: '2026-04-01' },
    });
    expect((await firstError(validateOwnedValue(context(future), '2026-03-31'))).code).toBe(
      'VALUE_OUT_OF_RANGE',
    );
    expect(
      (await firstError(validateOwnedValue(context(attribute('date')), '2026-02-30'))).code,
    ).toBe('INVALID');
  });
  it('needs an offset and stores UTC truncated to the precision', async () => {
    const stamp = attribute('date_time');
    const result = await validateOwnedValue(context(stamp), '2026-03-31T18:00:45+02:00');
    expect(result).toMatchObject({ columns: { date_time_value: '2026-03-31T16:00:00Z' } });
    expect(
      (await firstError(validateOwnedValue(context(stamp), '2026-03-31T18:00:00'))).details?.[
        'reason'
      ],
    ).toBe('timezone_offset_required');
    const seconds = attribute('date_time', { precision: 'second' });
    expect(await validateOwnedValue(context(seconds), '2026-03-31T18:00:45Z')).toMatchObject({
      columns: { date_time_value: '2026-03-31T18:00:45Z' },
    });
    const bounded = attribute('date_time', { max: 'now' });
    expect(
      (await firstError(validateOwnedValue(context(bounded), '2027-01-01T00:00:00Z'))).code,
    ).toBe('VALUE_OUT_OF_RANGE');
  });
});

describe('url', () => {
  const url = attribute(
    'url',
    { allowed_domains: ['youtube.com', '*.vimeo.com'], allowed_schemes: ['https'] },
    { is_unique: true },
  );

  it('accepts an allowed domain and builds label and key', async () => {
    const result = await validateOwnedValue(context(url), 'https://YouTube.com/watch?v=1');
    expect(result).toMatchObject({
      name: 'youtube.com/watch?v=1',
      columns: { url_value: 'https://youtube.com/watch?v=1' },
      uniqueKey: 'youtube.com/watch?v=1',
    });
    const bare = await validateOwnedValue(context(url), 'https://youtube.com/');
    expect(bare).toMatchObject({ uniqueKey: 'youtube.com' });
    expect(await validateOwnedValue(context(url), 'https://player.vimeo.com/x')).toMatchObject({
      kind: 'owned',
    });
  });
  it('refuses other schemes, domains and credentials', async () => {
    expect((await firstError(validateOwnedValue(context(url), 'http://youtube.com/'))).code).toBe(
      'URL_SCHEME_NOT_ALLOWED',
    );
    expect((await firstError(validateOwnedValue(context(url), 'https://example.com/'))).code).toBe(
      'URL_DOMAIN_NOT_ALLOWED',
    );
    expect((await firstError(validateOwnedValue(context(url), 'https://vimeo.com/'))).code).toBe(
      'URL_DOMAIN_NOT_ALLOWED',
    );
    expect(
      (await firstError(validateOwnedValue(context(url), 'https://u:p@youtube.com/'))).details?.[
        'reason'
      ],
    ).toBe('credentials_not_allowed');
    expect((await firstError(validateOwnedValue(context(url), 'not a url'))).code).toBe('INVALID');
  });
});

describe('email', () => {
  const email = attribute('email', { allowed_domains: ['brand.com'] }, { is_unique: true });
  it('accepts an address of an allowed domain', async () => {
    expect(await validateOwnedValue(context(email), 'Support@Brand.com')).toMatchObject({
      name: 'Support@Brand.com',
      columns: { email_value: 'Support@Brand.com' },
      uniqueKey: 'support@brand.com',
    });
  });
  it('refuses a malformed address and another domain', async () => {
    for (const bad of ['no-at-sign', 'a@b', 'a..b@brand.com', '@brand.com', 'a b@brand.com']) {
      expect((await firstError(validateOwnedValue(context(email), bad))).code).toBe('INVALID');
    }
    expect((await firstError(validateOwnedValue(context(email), 'a@other.com'))).code).toBe(
      'EMAIL_DOMAIN_NOT_ALLOWED',
    );
  });
});

describe('file', () => {
  const pdf = encodePublicId('ast', uuid);
  const png = encodePublicId('ast', '0192f0a2-0000-7000-8000-000000000002');
  const exe = encodePublicId('ast', '0192f0a2-0000-7000-8000-000000000003');
  const priv = encodePublicId('ast', '0192f0a2-0000-7000-8000-000000000004');
  const assets = new FakeAssets({
    [uuid]: { bytes: 7 * 1024 * 1024 },
    '0192f0a2-0000-7000-8000-000000000002': { mimeType: 'image/png', kind: 'image' },
    '0192f0a2-0000-7000-8000-000000000003': { mimeType: 'application/x-msdownload' },
    '0192f0a2-0000-7000-8000-000000000004': { isPrivate: true, bytes: 10 },
  });
  const sheet = attribute('file', {
    allowed_mime_types: ['application/pdf'],
    max_file_size_bytes: 5 * 1024 * 1024,
  });

  it('AC-F06-14: refuses a file that is too large, and one of another type', async () => {
    expect(
      (await firstError(validateOwnedValue(context(sheet, assets), { asset: pdf }))).code,
    ).toBe('FILE_TOO_LARGE');
    expect(
      (await firstError(validateOwnedValue(context(sheet, assets), { asset: png }))).code,
    ).toBe('FILE_TYPE_NOT_ALLOWED');
  });
  it('always refuses executables, and private files on a visible attribute', async () => {
    const any = attribute('file', {});
    expect((await firstError(validateOwnedValue(context(any, assets), { asset: exe }))).code).toBe(
      'FILE_TYPE_NOT_ALLOWED',
    );
    expect((await firstError(validateOwnedValue(context(any, assets), { asset: priv }))).code).toBe(
      'FILE_NOT_PUBLIC',
    );
    const hidden = attribute('file', {}, { visible_in_storefront: false });
    expect(await validateOwnedValue(context(hidden, assets), { asset: priv })).toMatchObject({
      columns: { file_asset_id: '0192f0a2-0000-7000-8000-000000000004' },
      name: 'size-chart.pdf',
    });
  });
  it('treats an unknown asset as not found and a URL import as pending', async () => {
    const unknown = encodePublicId('ast', '0192f0a2-0000-7000-8000-0000000000ff');
    expect(
      (await firstError(validateOwnedValue(context(sheet, assets), { asset: unknown }))).code,
    ).toBe('NOT_FOUND');
    const error = await firstError(
      validateOwnedValue(context(sheet, assets), { url: 'https://example.com/a.pdf' }),
    );
    expect(error.code).toBe('ASSET_NOT_READY');
  });
});

describe('rich_text', () => {
  const rich = attribute('rich_text', { allowed_blocks: ['paragraph', 'header', 'image'] });
  const doc = (...blocks: unknown[]) => ({ blocks });

  it('AC-F06-19: strips scripts and event handlers', async () => {
    const result = await validateOwnedValue(
      context(rich),
      doc({
        type: 'paragraph',
        data: {
          text: 'Wash <b onclick="steal()">at 30°</b><script>alert(1)</script> <img src=x onerror=alert(1)> now',
        },
      }),
    );
    expect(result.kind).toBe('owned');
    if (result.kind !== 'owned') return;
    const stored = JSON.stringify(result.columns.rich_text);
    expect(stored).not.toMatch(/script|onclick|onerror|alert|steal/i);
    expect(stored).toContain('<b>at 30°</b>');
    expect(result.columns.rich_text_plaintext).toBe('Wash at 30°  now');
    expect(result.name).toBe('Wash at 30°  now');
  });
  it('keeps safe links and drops javascript: links', () => {
    const all = ['bold', 'italic', 'underline', 'link', 'code'] as const;
    expect(sanitizeInline('<a href="https://example.com/a?b=1&c=2">x</a>', all)).toBe(
      '<a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">x</a>',
    );
    expect(sanitizeInline('<a href="javascript:alert(1)">x</a>', all)).toBe('x');
    expect(sanitizeInline('<a href=" jav&#x61;script:alert(1)">x</a>', all)).toBe('x');
    expect(sanitizeInline('<a href="mailto:a@b.com">m</a>', all)).toContain('mailto:a@b.com');
  });
  it('closes marks in order and honours the allowed marks', () => {
    expect(sanitizeInline('<b><i>x</b>y', ['bold', 'italic'])).toBe('<b><i>x</i></b>y');
    expect(sanitizeInline('<b>x</b>', ['italic'])).toBe('x');
    expect(sanitizeInline('1 < 2 & 3 > 2', ['bold'])).toBe('1 &lt; 2 &amp; 3 &gt; 2');
  });
  it('refuses blocks and header levels that are not allowed', async () => {
    const block = await firstError(
      validateOwnedValue(context(rich), doc({ type: 'quote', data: { text: 'x' } })),
    );
    expect(block).toMatchObject({ code: 'INVALID', details: { reason: 'block_not_allowed' } });
    const level = await firstError(
      validateOwnedValue(context(rich), doc({ type: 'header', data: { text: 'x', level: 1 } })),
    );
    expect(level.details?.['reason']).toBe('header_level_not_allowed');
  });
  it('limits the plaintext length and clears an empty document', async () => {
    const short = attribute('rich_text', { max_length: 5 });
    expect(
      (
        await firstError(
          validateOwnedValue(
            context(short),
            doc({ type: 'paragraph', data: { text: 'abcdefgh' } }),
          ),
        )
      ).code,
    ).toBe('VALUE_TOO_LONG');
    expect(
      await validateOwnedValue(
        context(rich),
        doc({ type: 'paragraph', data: { text: '<b></b>' } }),
      ),
    ).toEqual({ kind: 'clear' });
  });
  it('checks that an image block points at a ready image', async () => {
    const image = encodePublicId('ast', uuid);
    const assets = new FakeAssets({ [uuid]: { mimeType: 'image/png', kind: 'image' } });
    expect(
      await validateOwnedValue(
        context(rich, assets),
        doc({ type: 'image', data: { asset: image } }),
      ),
    ).toMatchObject({ kind: 'owned' });
    const document = new FakeAssets({ [uuid]: {} });
    expect(
      (
        await firstError(
          validateOwnedValue(
            context(rich, document),
            doc({ type: 'image', data: { asset: image } }),
          ),
        )
      ).details?.['reason'],
    ).toBe('image_block_needs_an_image');
    expect(
      (
        await firstError(
          validateOwnedValue(context(rich), doc({ type: 'image', data: { asset: image } })),
        )
      ).code,
    ).toBe('NOT_FOUND');
  });
});
