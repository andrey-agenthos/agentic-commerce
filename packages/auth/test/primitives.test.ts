import { describe, expect, it } from 'vitest';
import {
  checkPasswordPolicy,
  clearCookie,
  csrfTokenFor,
  generateToken,
  hashPassword,
  hashToken,
  normalizeEmail,
  parseCookies,
  safeEqual,
  serializeCookie,
  verifyPassword,
} from '../src/index.js';

describe('password policy (BR-F01-10)', () => {
  const email = 'ana@example.com';
  it('accepts a long unpredictable passphrase', async () => {
    expect(await checkPasswordPolicy({ password: 'violet-anchor-mosaic-7142', email })).toEqual([]);
  });
  it('reports every reason it finds', async () => {
    expect(await checkPasswordPolicy({ password: 'short', email })).toContain('too_short');
    expect(await checkPasswordPolicy({ password: 'password1234', email })).toContain('too_weak');
    expect(await checkPasswordPolicy({ password: 'x'.repeat(129), email })).toContain('too_long');
    expect(
      await checkPasswordPolicy({ password: `my-${email}-violet-anchor-7142`, email }),
    ).toContain('contains_email');
  });
  it('refuses a reused password', async () => {
    const password = 'violet-anchor-mosaic-7142';
    const history = [await hashPassword(password)];
    expect(await checkPasswordPolicy({ password, email, history })).toContain('reused');
  });
  it('hashes with argon2id and verifies after NFKC normalisation', async () => {
    const hash = await hashPassword('ｐassword-ünïcode-9931-zebra');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'password-ünïcode-9931-zebra')).toBe(true);
    expect(await verifyPassword(hash, 'password-ünïcode-9931-zebrb')).toBe(false);
  });
});

describe('email normalisation', () => {
  it('lowercases, trims and rejects malformed addresses', () => {
    expect(normalizeEmail(' Ana@Example.COM ')).toBe('ana@example.com');
    expect(normalizeEmail('not-an-email')).toBeNull();
    expect(normalizeEmail('a@b@c.com')).toBeNull();
  });
});

describe('tokens and cookies', () => {
  it('stores only a hash of the token and compares in constant time', () => {
    const token = generateToken();
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(hashToken(token).equals(hashToken(token))).toBe(true);
    expect(hashToken(token).equals(hashToken(`${token}x`))).toBe(false);
    expect(safeEqual('a', 'a')).toBe(true);
    expect(safeEqual('a', 'b')).toBe(false);
  });
  it('binds the CSRF token to the session token and the secret', () => {
    const secret = 's'.repeat(40);
    expect(csrfTokenFor('t1', secret)).toBe(csrfTokenFor('t1', secret));
    expect(csrfTokenFor('t1', secret)).not.toBe(csrfTokenFor('t2', secret));
    expect(csrfTokenFor('t1', secret)).not.toBe(csrfTokenFor('t1', 'x'.repeat(40)));
  });
  it('parses and writes cookies', () => {
    expect(parseCookies('a=1; b=two%20words')).toEqual({ a: '1', b: 'two words' });
    expect(serializeCookie('session', 'v', { secure: true, maxAge: 60 })).toMatch(
      /HttpOnly.*Secure|Secure.*HttpOnly/,
    );
    expect(clearCookie('session', { secure: false })).toMatch(/Max-Age=0/i);
  });
});
