import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ApiError,
  ERROR_MESSAGES,
  ErrorBodySchema,
  MAX_ERRORS_PER_RESPONSE,
  STANDARD_ERROR_CODES,
  isStandardErrorCode,
  toErrorBody,
  zodErrorToApiError,
} from '../src/index.js';

describe('standard error codes (9.3.2)', () => {
  it('has a message for every code and no message without a code', () => {
    expect(Object.keys(ERROR_MESSAGES).sort()).toEqual(Object.keys(STANDARD_ERROR_CODES).sort());
  });

  it('uses the HTTP statuses of the spec', () => {
    expect(STANDARD_ERROR_CODES.UNAUTHENTICATED.status).toBe(401);
    expect(STANDARD_ERROR_CODES.PERMISSION_DENIED.status).toBe(403);
    expect(STANDARD_ERROR_CODES.NOT_FOUND.status).toBe(404);
    expect(STANDARD_ERROR_CODES.CONFLICT.status).toBe(409);
    expect(STANDARD_ERROR_CODES.PAYLOAD_TOO_LARGE.status).toBe(413);
    expect(STANDARD_ERROR_CODES.UNSUPPORTED_MEDIA_TYPE.status).toBe(415);
    expect(STANDARD_ERROR_CODES.RATE_LIMITED.status).toBe(429);
    expect(STANDARD_ERROR_CODES.INTERNAL.status).toBe(500);
    expect(STANDARD_ERROR_CODES.MAINTENANCE.status).toBe(503);
    expect(STANDARD_ERROR_CODES.TIMEOUT.status).toBe(504);
  });

  it('recognises standard codes only', () => {
    expect(isStandardErrorCode('NOT_FOUND')).toBe(true);
    expect(isStandardErrorCode('INSUFFICIENT_STOCK')).toBe(false);
    expect(isStandardErrorCode('toString')).toBe(false);
  });
});

describe('ApiError', () => {
  it('fills message, message_key and status from the code', () => {
    const error = new ApiError({ code: 'NOT_FOUND' });
    expect(error.status).toBe(404);
    expect(error.items).toEqual([
      { code: 'NOT_FOUND', message: ERROR_MESSAGES.NOT_FOUND, message_key: 'errors.NOT_FOUND' },
    ]);
  });

  it('keeps field, params and details', () => {
    const error = new ApiError({
      code: 'TOO_LONG',
      field: 'name',
      params: { max: '5' },
      details: { max: 5 },
    });
    expect(error.items[0]).toMatchObject({
      field: 'name',
      params: { max: '5' },
      details: { max: 5 },
    });
  });

  it('needs status and message for a domain code', () => {
    // The types refuse both; code without types gets a clear error.
    // @ts-expect-error -- no message
    expect(() => new ApiError({ code: 'INSUFFICIENT_STOCK' })).toThrow(/explicit message/);
    const item = { code: 'INSUFFICIENT_STOCK', message: 'Not enough stock.' };
    // @ts-expect-error -- no status
    expect(() => new ApiError(item)).toThrow(/explicit status/);
    const error = new ApiError(
      {
        code: 'INSUFFICIENT_STOCK',
        message: 'Not enough stock.',
        messageKey: 'inventory.errors.insufficient',
      },
      { status: 409 },
    );
    expect(error.status).toBe(409);
    expect(error.items[0]?.message_key).toBe('inventory.errors.insufficient');
  });

  it('caps the list at 50 errors', () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      code: 'INVALID' as const,
      field: `f${String(i)}`,
    }));
    expect(new ApiError(many).items).toHaveLength(MAX_ERRORS_PER_RESPONSE);
  });

  it('renders the envelope of 9.3.1', () => {
    const body = toErrorBody(
      new ApiError({ code: 'CONFLICT' }),
      'req_x',
      'https://docs.example.test',
    );
    expect(ErrorBodySchema.parse(body)).toEqual(body);
    expect(body.documentation_url).toBe('https://docs.example.test/errors/CONFLICT');
    expect(body.request_id).toBe('req_x');
  });
});

describe('Zod issues become field errors', () => {
  const schema = z.object({
    name: z.string().min(2).max(5),
    qty: z.number().int().min(1).max(10),
    email: z.email(),
    kind: z.enum(['a', 'b']),
    tags: z.array(z.string()).max(1),
    nested: z.object({ items: z.array(z.object({ sku: z.string() })) }),
  });

  function errorsOf(input: unknown) {
    const result = schema.safeParse(input);
    if (result.success) throw new Error('expected failure');
    return zodErrorToApiError(result.error, input).items;
  }

  it('reports every problem at once with the standard codes and JSON paths', () => {
    const items = errorsOf({
      name: 'x',
      qty: 11,
      email: 'nope',
      kind: 'c',
      tags: ['a', 'b'],
      nested: { items: [{ sku: 1 }] },
    });
    const byField: Record<string, string> = {};
    for (const item of items) byField[item.field ?? ''] = item.code;
    expect(byField).toEqual({
      name: 'TOO_SHORT',
      qty: 'OUT_OF_RANGE',
      email: 'INVALID_FORMAT',
      kind: 'INVALID',
      tags: 'TOO_LONG',
      'nested.items[0].sku': 'INVALID',
    });
  });

  it('reports a missing key as REQUIRED', () => {
    const items = errorsOf({});
    expect(items.find((item) => item.field === 'name')?.code).toBe('REQUIRED');
    expect(items.find((item) => item.field === 'nested')?.code).toBe('REQUIRED');
  });

  it('keeps the bounds in details', () => {
    const items = errorsOf({ name: 'x' });
    expect(items.find((item) => item.field === 'name')?.details).toEqual({ min: '2' });
  });
});
