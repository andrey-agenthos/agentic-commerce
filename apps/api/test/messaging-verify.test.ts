import type { schema } from '@commerce/db';
import { describe, expect, it } from 'vitest';
import {
  dmarcPolicyOf,
  expectedRecords,
  FAIL_AFTER_MS,
  matches,
  nextStatus,
} from '../src/automations/messaging-verify.js';

/** F19.7 §7.6 DNS record matching and the verification state machine (pure). */

const record = (fields: Partial<schema.SenderDnsRecord>): schema.SenderDnsRecord => ({
  type: 'TXT',
  host: 'shop.test',
  value: '',
  purpose: 'verification',
  required: true,
  status: 'pending',
  last_checked_at: null,
  ...fields,
});

describe('record matching', () => {
  it('needs every SPF include of the expected record', () => {
    const spf = record({ purpose: 'spf', value: 'v=spf1 include:spf.relay.test ~all' });
    expect(matches(spf, ['v=spf1 include:_spf.google.com include:spf.relay.test -all'])).toBe(true);
    expect(matches(spf, ['v=spf1 include:_spf.google.com -all'])).toBe(false);
    expect(matches(record({ purpose: 'spf', value: 'v=spf1 ~all' }), ['v=spf1 mx -all'])).toBe(
      true,
    );
  });

  it('matches CNAME and MX targets without the trailing dot and priority', () => {
    expect(matches(record({ type: 'CNAME', value: 'K1.dkim.example.' }), ['k1.dkim.example'])).toBe(
      true,
    );
    expect(
      matches(record({ type: 'MX', value: '10 feedback.example.com' }), ['feedback.example.com']),
    ).toBe(true);
  });

  it('accepts any DKIM key for a selector and reads the DMARC policy', () => {
    expect(
      matches(record({ purpose: 'dkim', value: 'v=DKIM1; p=' }), ['v=DKIM1; k=rsa; p=MIGf']),
    ).toBe(true);
    expect(matches(record({ purpose: 'dkim', value: 'v=DKIM1; p=' }), ['v=DKIM1; p='])).toBe(false);
    expect(dmarcPolicyOf(['v=DMARC1; p=reject; rua=mailto:x@y.z'])).toBe('reject');
    expect(dmarcPolicyOf(['v=spf1 -all'])).toBe('missing');
  });

  it('does not add an ownership record when the provider manages the domain', () => {
    const records = expectedRecords('shop.test', {
      provider: [
        { type: 'CNAME', host: 'a._domainkey.shop.test', value: 'a.dkim', purpose: 'dkim' },
      ],
    });
    expect(records.map((item) => item.purpose)).toEqual(['dkim', 'spf', 'dmarc']);
  });
});

describe('§7.6 transitions', () => {
  const start = new Date('2026-12-01T00:00:00Z');
  const later = new Date(start.getTime() + FAIL_AFTER_MS);
  it.each([
    ['pending', true, start, false, 'verified'],
    ['pending', false, start, false, 'pending'],
    ['pending', false, later, false, 'failed'],
    ['verified', false, later, false, 'degraded'],
    ['degraded', true, start, false, 'verified'],
    ['degraded', false, later, false, 'failed'],
    ['failed', true, later, false, 'failed'],
    ['failed', false, later, true, 'pending'],
    ['failed', true, later, true, 'verified'],
  ] as const)('%s, ok=%s → %s', (current, ok, now, requested, expected) => {
    expect(nextStatus(current, start, ok, now, requested)).toBe(expected);
  });
});
