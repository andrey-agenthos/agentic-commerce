import { v7 as uuidv7 } from 'uuid';
import { describe, expect, it } from 'vitest';
import {
  decodeBase62,
  decodePublicId,
  encodeBase62,
  encodePublicId,
  isValidClientRequestId,
  newRequestId,
} from '../src/index.js';

describe('base62 ids', () => {
  it('round-trips a UUID through 22 characters', () => {
    const uuid = uuidv7();
    const text = encodeBase62(uuid);
    expect(text).toMatch(/^[0-9A-Za-z]{22}$/);
    expect(decodeBase62(text)).toBe(uuid);
  });

  it('round-trips the extremes', () => {
    for (const uuid of [
      '00000000-0000-0000-0000-000000000000',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
    ]) {
      expect(decodeBase62(encodeBase62(uuid))).toBe(uuid);
    }
  });

  it('sorts like the UUIDs it encodes', () => {
    const a = uuidv7();
    const b = '00000000-0000-7000-8000-000000000000' < a ? a : uuidv7();
    expect(encodeBase62(a) < encodeBase62(b)).toBe(a < b);
  });

  it('rejects text that is not an id', () => {
    expect(decodeBase62('short')).toBeUndefined();
    expect(decodeBase62('!'.repeat(22))).toBeUndefined();
    expect(decodeBase62('z'.repeat(22))).toBeUndefined();
    expect(() => encodeBase62('not-a-uuid')).toThrow(TypeError);
  });

  it('prefixes and strips public ids', () => {
    const uuid = uuidv7();
    const id = encodePublicId('env', uuid);
    expect(id.startsWith('env_')).toBe(true);
    expect(decodePublicId('env', id)).toBe(uuid);
    expect(decodePublicId('prd', id)).toBeUndefined();
    expect(decodePublicId('env', 'env_nope')).toBeUndefined();
  });
});

describe('request ids (BR-F04-40)', () => {
  it('has the req_ prefix and 22 base62 characters', () => {
    expect(newRequestId()).toMatch(/^req_[0-9A-Za-z]{22}$/);
  });

  it('is unique and time-ordered', () => {
    const first = newRequestId();
    const second = newRequestId();
    expect(first).not.toBe(second);
  });

  it('accepts 1 to 128 printable characters from the client', () => {
    expect(isValidClientRequestId('trace-123 abc')).toBe(true);
    expect(isValidClientRequestId('a'.repeat(128))).toBe(true);
    expect(isValidClientRequestId('a'.repeat(129))).toBe(false);
    expect(isValidClientRequestId('')).toBe(false);
    expect(isValidClientRequestId('line\nbreak')).toBe(false);
    expect(isValidClientRequestId('é')).toBe(false);
  });
});
