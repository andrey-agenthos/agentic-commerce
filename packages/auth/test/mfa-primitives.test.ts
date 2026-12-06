import { describe, expect, it } from 'vitest';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCode,
  hotp,
  ipInCidrs,
  matchTotp,
  mfaDeadline,
  normalizeRecoveryCode,
} from '../src/index.js';

const RFC_SECRET = Buffer.from('12345678901234567890');

describe('TOTP (BR-F01-30)', () => {
  it('matches the RFC 4226 HOTP test vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676'];
    expected.forEach((code, counter) => {
      expect(hotp(RFC_SECRET, counter)).toBe(code);
    });
  });

  it('matches the RFC 6238 SHA-1 vector and accepts one step of drift only', () => {
    const at = new Date(59 * 1000);
    expect(hotp(RFC_SECRET, 1, 'sha1', 8)).toBe('94287082');
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, 1), at)).toBe(1);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, 0), at)).toBe(0);
    expect(matchTotp(RFC_SECRET, hotp(RFC_SECRET, 3), at)).toBeNull();
    expect(matchTotp(RFC_SECRET, '12345', at)).toBeNull();
  });

  it('round-trips base32', () => {
    expect(base32Decode(base32Encode(RFC_SECRET)).equals(RFC_SECRET)).toBe(true);
  });
});

describe('recovery codes', () => {
  it('generates codes that normalise to themselves', () => {
    const code = generateRecoveryCode();
    expect(normalizeRecoveryCode(code.toLowerCase())).toBe(normalizeRecoveryCode(code));
  });
});

describe('organization access helpers (§8.12)', () => {
  it('checks CIDR blocks for IPv4, IPv6 and mapped addresses', () => {
    expect(ipInCidrs('203.0.113.9', ['203.0.113.0/24'])).toBe(true);
    expect(ipInCidrs('198.51.100.1', ['203.0.113.0/24'])).toBe(false);
    expect(ipInCidrs('::ffff:203.0.113.9', ['203.0.113.0/24'])).toBe(true);
    expect(ipInCidrs('2001:db8::1', ['2001:db8::/32'])).toBe(true);
    expect(ipInCidrs('not-an-ip', ['0.0.0.0/0'])).toBe(false);
  });

  it('puts the MFA deadline after the later of enforcement and joining', () => {
    const since = new Date('2026-01-10T00:00:00Z');
    const joinedEarly = new Date('2026-01-01T00:00:00Z');
    const joinedLate = new Date('2026-01-20T00:00:00Z');
    expect(
      mfaDeadline({ mfaRequiredSince: since, mfaGraceDays: 7 }, joinedEarly).toISOString(),
    ).toBe('2026-01-17T00:00:00.000Z');
    expect(
      mfaDeadline({ mfaRequiredSince: since, mfaGraceDays: 7 }, joinedLate).toISOString(),
    ).toBe('2026-01-27T00:00:00.000Z');
  });
});
