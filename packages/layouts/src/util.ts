import { createHash, randomBytes } from 'node:crypto';
import type { Issue } from './types.js';

export type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** BR-F27-13: 10 base62 characters. Rejection sampling keeps the distribution uniform. */
export function newNodeId(random: (size: number) => Uint8Array = randomBytes): string {
  let out = '';
  while (out.length < 10) {
    for (const byte of random(16)) {
      if (byte < 248 && out.length < 10) out += ALPHABET.charAt(byte % 62);
    }
  }
  return out;
}

/** JSON with object keys sorted, so equal values serialize equally (the push hash, BR-F27-02). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  const out = JSON.stringify(value) as string | undefined;
  return out ?? 'null';
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export class Issues {
  readonly list: Issue[] = [];
  add(code: string, path: string, details?: Record<string, unknown>): undefined {
    this.list.push(details ? { code, path, details } : { code, path });
    return undefined;
  }
  invalid(path: string, reason: string, extra: Record<string, unknown> = {}): undefined {
    return this.add('INVALID', path, { reason, ...extra });
  }
}

/** Length in characters (code points), not UTF-16 units: `max` limits count what people see. */
export const charLength = (text: string): number => Array.from(text).length;

export const join = (base: string, key: string): string => (base === '' ? key : `${base}.${key}`);
export const deepEqual = (a: unknown, b: unknown): boolean => canonicalJson(a) === canonicalJson(b);
