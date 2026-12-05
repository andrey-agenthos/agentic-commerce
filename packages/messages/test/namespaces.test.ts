import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MESSAGE_KEY_PATTERN,
  NAMESPACES,
  isRegisteredNamespace,
  keyFormatProblem,
  namespaceOf,
} from '../src/index.js';
import { sourceHash } from '../src/tooling.js';

describe('namespaces', () => {
  it('has the 34 v1 namespaces, each matching the ui_namespace pattern', () => {
    expect(NAMESPACES).toHaveLength(34);
    for (const n of NAMESPACES) expect(n.key).toMatch(/^[a-z][a-z0-9_]{1,31}$/);
    expect(isRegisteredNamespace('orders')).toBe(true);
    expect(isRegisteredNamespace('nope')).toBe(false);
  });

  it('matches the rows seeded by the db migration', () => {
    const dir = fileURLToPath(new URL('../../db/migrations/', import.meta.url));
    const file = readdirSync(dir).find(
      (f) =>
        f.endsWith('.sql') &&
        readFileSync(`${dir}${f}`, 'utf8').includes('INSERT INTO "ui_namespace"'),
    );
    expect(file).toBeDefined();
    const sql = readFileSync(`${dir}${file ?? ''}`, 'utf8');
    const seeded = [...sql.matchAll(/\('(\w+)', '(F\d+)', '(\w+)', '(\w+)'\)/g)].map((m) => ({
      key: m[1],
      owner_module: m[2],
      surface: m[3],
      load: m[4],
    }));
    expect(seeded).toEqual(NAMESPACES.map((n) => ({ ...n })));
  });
});

describe('key format (BR-F26-01)', () => {
  it.each([
    'orders.list.empty_title',
    'customers.enum.customer_status.disabled',
    'org.permission.orders.refund.label',
    'errors.INSUFFICIENT_STOCK',
    'storefront.errors.INSUFFICIENT_STOCK',
  ])('accepts %s', (key) => {
    expect(MESSAGE_KEY_PATTERN.test(key)).toBe(true);
    expect(keyFormatProblem(key)).toBeNull();
  });

  it.each([
    'orders',
    'orders.refund',
    'Orders.list.x',
    'orders.List.x',
    'orders.list.',
    'orders..x',
    'nope.list.x',
  ])('rejects %s', (key) => {
    expect(keyFormatProblem(key)).not.toBeNull();
  });

  it('splits the namespace', () => {
    expect(namespaceOf('orders.list.x')).toBe('orders');
  });
});

describe('sourceHash', () => {
  const p = [{ name: 'count', type: 'integer', example: 1 }] as const;
  it('ignores whitespace at the edges, examples and placeholder order', () => {
    expect(sourceHash(' {count} x\r\n', p)).toBe(
      sourceHash('{count} x', [{ ...p[0], example: 99 }]),
    );
  });
  it('changes with the wording or a placeholder type', () => {
    expect(sourceHash('{count} y', p)).not.toBe(sourceHash('{count} x', p));
    expect(sourceHash('{count} x', [{ ...p[0], type: 'number' }])).not.toBe(
      sourceHash('{count} x', p),
    );
  });
});
