import { describe, expect, it } from 'vitest';
import { ApiError, evaluatePredicate, parsePredicate, type Predicate } from '../src/index.js';

function failure(run: () => unknown): ApiError {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected an ApiError');
}

const ORDER = {
  data: {
    channel: { slug: 'pl' },
    total_gross: { amount: '750.00' },
    note: null,
    lines: [{ sku: 'TSH-001' }, { sku: 'MUG-9' }],
    tags: ['gift', 'new'],
  },
};

function holds(predicate: unknown, document: unknown = ORDER): boolean {
  return evaluatePredicate(parsePredicate(predicate), document);
}

describe('parsePredicate', () => {
  it('parses the example of 8.10', () => {
    const predicate = parsePredicate({
      and: [
        { 'data.channel.slug': { eq: 'pl' } },
        { 'data.total_gross.amount': { gte: '500.00' } },
        { 'data.lines[].sku': { starts_with: 'TSH-' } },
      ],
    });
    expect(predicate.kind).toBe('and');
    expect(evaluatePredicate(predicate, ORDER)).toBe(true);
  });

  it.each([
    ['a non-object', 'x', 'predicate_must_be_an_object'],
    ['two keys', { a: { eq: 1 }, b: { eq: 2 } }, 'predicate_needs_exactly_one_key'],
    ['an empty and', { and: [] }, 'must_be_a_non_empty_array'],
    ['an unknown operator', { a: { like: 'x' } }, 'unknown_operator'],
    ['two operators', { a: { eq: 1, neq: 2 } }, 'comparison_needs_exactly_one_operator'],
    ['in without an array', { a: { in: 'x' } }, 'operand_must_be_a_non_empty_array_of_scalars'],
    ['a short between', { a: { between: [1] } }, 'operand_must_be_a_pair'],
    ['a text exists', { a: { exists: 'yes' } }, 'operand_must_be_a_boolean'],
    ['a negative size', { a: { size_gt: -1 } }, 'operand_must_be_a_non_negative_integer'],
    ['a long pattern', { a: { matches: 'x'.repeat(201) } }, 'pattern_too_long'],
    ['an object operand', { a: { eq: { b: 1 } } }, 'operand_must_be_a_scalar'],
    ['a bad path', { 'a b': { eq: 1 } }, 'invalid_path'],
  ])('rejects %s', (_label, input, reason) => {
    const error = failure(() => parsePredicate(input));
    expect(error.items[0]).toMatchObject({ code: 'INVALID', details: { reason } });
  });

  it('caps the members of in / nin in a list filter at 100', () => {
    const ids = Array.from({ length: 101 }, (_, i) => `prd_${String(i)}`);
    const fields = { id: ['in'] } as const;
    const error = failure(() => parsePredicate({ id: { in: ids } }, { fields }));
    expect(error.items[0]).toMatchObject({ code: 'TOO_MANY_ITEMS', field: 'filter.id' });
    expect(() => parsePredicate({ id: { in: ids.slice(0, 100) } }, { fields })).not.toThrow();
    // Webhook filters are not list filters: no cap beyond the 8 KB limit.
    expect(() => parsePredicate({ id: { in: ids } })).not.toThrow();
  });

  it('reports every mistake at once', () => {
    const error = failure(() => parsePredicate({ and: [{ a: { like: 1 } }, { b: { in: 1 } }] }));
    expect(error.items).toHaveLength(2);
  });

  it('enforces the limits with QUERY_TOO_COMPLEX', () => {
    let deep: unknown = { a: { eq: 1 } };
    for (let i = 0; i < 6; i += 1) deep = { not: deep };
    expect(failure(() => parsePredicate(deep)).items[0]).toMatchObject({
      code: 'QUERY_TOO_COMPLEX',
      details: { limit: 'depth' },
    });

    const many = { and: Array.from({ length: 51 }, (_, i) => ({ [`f${String(i)}`]: { eq: 1 } })) };
    expect(failure(() => parsePredicate(many)).items[0]).toMatchObject({
      details: { limit: 'comparisons' },
    });

    const big = { a: { eq: 'x'.repeat(9000) } };
    expect(failure(() => parsePredicate(big)).items[0]).toMatchObject({
      details: { limit: 'bytes' },
    });
  });

  it('restricts fields and operators to what a list declares', () => {
    const fields = { status: ['eq', 'in'], 'metadata.*': ['eq'] } as const;
    expect(() => parsePredicate({ status: { in: ['a'] } }, { fields })).not.toThrow();
    expect(() => parsePredicate({ 'metadata.erp': { eq: 'x' } }, { fields })).not.toThrow();

    const unknown = failure(() => parsePredicate({ colour: { eq: 'x' } }, { fields }));
    expect(unknown.items[0]).toMatchObject({
      code: 'INVALID',
      field: 'filter.colour',
      details: { reason: 'field_not_filterable' },
    });
    const badOp = failure(() => parsePredicate({ status: { gt: 'x' } }, { fields }));
    expect(badOp.items[0]).toMatchObject({
      field: 'filter.status',
      details: { reason: 'operator_not_allowed' },
    });
    const metadataOp = failure(() => parsePredicate({ 'metadata.erp': { gt: 'x' } }, { fields }));
    expect(metadataOp.items[0]).toMatchObject({ details: { reason: 'operator_not_allowed' } });
  });
});

describe('evaluatePredicate', () => {
  it('combines and / or / not', () => {
    expect(
      holds({ or: [{ 'data.channel.slug': { eq: 'de' } }, { 'data.tags': { contains: 'new' } }] }),
    ).toBe(true);
    expect(holds({ not: { 'data.channel.slug': { eq: 'pl' } } })).toBe(false);
    expect(
      holds({ and: [{ 'data.channel.slug': { eq: 'pl' } }, { 'data.note': { is_null: true } }] }),
    ).toBe(true);
  });

  it('treats a missing path as false, except exists:false and is_null:true', () => {
    expect(holds({ 'data.nope': { eq: 'x' } })).toBe(false);
    expect(holds({ 'data.nope': { neq: 'x' } })).toBe(false);
    expect(holds({ 'data.nope': { exists: false } })).toBe(true);
    expect(holds({ 'data.nope': { exists: true } })).toBe(false);
    expect(holds({ 'data.nope': { is_null: true } })).toBe(true);
    expect(holds({ 'data.note': { exists: true } })).toBe(true);
    expect(holds({ 'data.channel.slug': { is_null: true } })).toBe(false);
  });

  it('compares money as decimals, not text', () => {
    const doc = { amount: '1000.50' };
    expect(evaluatePredicate(parsePredicate({ amount: { gt: '999.99' } }), doc)).toBe(true);
    expect(evaluatePredicate(parsePredicate({ amount: { gt: '2000' } }), doc)).toBe(false);
    expect(evaluatePredicate(parsePredicate({ amount: { between: ['1000', '1001'] } }), doc)).toBe(
      true,
    );
    expect(evaluatePredicate(parsePredicate({ amount: { eq: 1000.5 } }), doc)).toBe(true);
    // Strings that are not numbers keep their text order (ISO timestamps sort correctly).
    const stamp = { at: '2026-11-02T10:00:00Z' };
    expect(evaluatePredicate(parsePredicate({ at: { gte: '2026-11-01T00:00:00Z' } }), stamp)).toBe(
      true,
    );
  });

  it('does not equate text that only looks like a number', () => {
    expect(evaluatePredicate(parsePredicate({ sku: { eq: '7' } }), { sku: '007' })).toBe(false);
  });

  it('supports in, nin, between, contains, starts_with, ends_with and size', () => {
    expect(holds({ 'data.channel.slug': { in: ['pl', 'de'] } })).toBe(true);
    expect(holds({ 'data.channel.slug': { nin: ['pl'] } })).toBe(false);
    expect(holds({ 'data.channel.slug': { starts_with: 'p' } })).toBe(true);
    expect(holds({ 'data.channel.slug': { ends_with: 'x' } })).toBe(false);
    expect(holds({ 'data.channel.slug': { contains: 'l' } })).toBe(true);
    expect(holds({ 'data.lines': { size_gt: 1 } })).toBe(true);
    expect(holds({ 'data.lines': { size_lt: 2 } })).toBe(false);
  });

  it('matches any array element with []', () => {
    expect(holds({ 'data.lines[].sku': { eq: 'MUG-9' } })).toBe(true);
    expect(holds({ 'data.lines[].sku': { eq: 'NOPE' } })).toBe(false);
  });

  it('needs an injected engine for matches (RE2 is not in the stack yet)', () => {
    const predicate: Predicate = parsePredicate({ 'data.channel.slug': { matches: '^p.$' } });
    expect(() => evaluatePredicate(predicate, ORDER)).toThrow(/regex engine/);
    const regex = (pattern: string) => new RegExp(pattern);
    expect(evaluatePredicate(predicate, ORDER, { regex })).toBe(true);
  });
});
