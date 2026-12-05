import { describe, expect, it } from 'vitest';
import { checkNumberFormat, renderNumber, sequenceKey } from '../src/number-format.js';

const spec = (format: string, reset = 'never', scope = 'environment') =>
  ({ format, start: 1, reset, scope }) as Parameters<typeof checkNumberFormat>[1];

describe('number formats (F05 §5.1.2)', () => {
  it('renders tokens in the store time zone (AC-F05-03)', () => {
    const at = new Date('2026-12-02T10:00:00.000Z');
    const context = { seq: 1, at, timeZone: 'Europe/Warsaw', channelCode: 'PL' };
    expect(renderNumber('{channel_code}-{yyyy}-{seq:6}', context)).toBe('PL-2026-000001');
    expect(renderNumber('FV/{seq}/{mm}/{yy}/{dd}', { ...context, seq: 124 })).toBe(
      'FV/124/12/26/02',
    );
    // 23:30 UTC on 31 December is already the next year in Warsaw, not in Honolulu.
    const newYear = new Date('2026-12-31T23:30:00.000Z');
    expect(renderNumber('{yyyy}', { ...context, at: newYear })).toBe('2027');
    expect(renderNumber('{yyyy}', { ...context, at: newYear, timeZone: 'Pacific/Honolulu' })).toBe(
      '2026',
    );
    // Padding never truncates.
    expect(renderNumber('{seq:3}', { ...context, seq: 12345 })).toBe('12345');
  });

  it('accepts the default formats', () => {
    expect(checkNumberFormat('order', spec('{seq}'))).toBeNull();
    expect(checkNumberFormat('invoice', spec('FV/{seq}/{mm}/{yyyy}', 'monthly'))).toBeNull();
    expect(
      checkNumberFormat('fulfillment', spec('{order_number}-{seq}', 'per_order', 'order')),
    ).toBeNull();
  });

  it('refuses formats that repeat numbers (AC-F05-04)', () => {
    expect(checkNumberFormat('invoice', spec('INV-{seq}', 'yearly'))).toMatchObject({
      code: 'NUMBER_FORMAT_NOT_UNIQUE',
    });
    expect(checkNumberFormat('invoice', spec('INV-{yyyy}-{seq}', 'monthly'))).toMatchObject({
      code: 'NUMBER_FORMAT_NOT_UNIQUE',
    });
    expect(checkNumberFormat('invoice', spec('INV-{yy}{mm}-{seq}', 'monthly'))).toBeNull();
  });

  it.each([
    ['no sequence', 'ORD-1', 'seq_exactly_once'],
    ['two sequences', '{seq}-{seq}', 'seq_exactly_once'],
    ['unknown token', 'X{id}-{seq}', 'unknown_token'],
    ['padding on a date', '{yyyy:4}-{seq}', 'unknown_token'],
    ['padding out of range', '{seq:13}', 'invalid_padding'],
    ['a space', 'A B-{seq}', 'invalid_literal'],
    ['an open brace', 'A{-{seq}', 'invalid_literal'],
    ['order number on an order', '{order_number}-{seq}', 'order_number_not_allowed'],
    ['too long once the sequence has ten digits', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ-{seq}', 'too_long'],
  ])('refuses %s', (_name, format, reason) => {
    expect(checkNumberFormat('order', spec(format))).toEqual({
      code: 'NUMBER_FORMAT_INVALID',
      reason,
    });
  });

  it('keys a sequence by scope and period', () => {
    const at = new Date('2026-03-05T12:00:00.000Z');
    const base = { at, timeZone: 'UTC', channelId: 'c1' };
    expect(sequenceKey({ reset: 'monthly', scope: 'channel' }, base)).toEqual({
      scopeKey: 'c1',
      periodKey: '2026-03',
    });
    expect(sequenceKey({ reset: 'yearly', scope: 'environment' }, base)).toEqual({
      scopeKey: 'environment',
      periodKey: '2026',
    });
    expect(sequenceKey({ reset: 'never', scope: 'environment' }, base).periodKey).toBe('all');
  });
});
