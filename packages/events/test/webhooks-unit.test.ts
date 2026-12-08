import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  checkTargetUrl,
  createSecretVault,
  httpSend,
  isBlockedAddress,
  selectFields,
  signatureHeader,
  subscriptionMatches,
  verifySignature,
} from '../src/index.js';

describe('webhook helpers', () => {
  it('blocks private, loopback, link-local, CGNAT and multicast addresses', () => {
    for (const ip of [
      '10.0.0.5',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '100.64.0.1',
      '224.0.0.1',
      '::1',
      'fd00::1',
      '::ffff:10.0.0.1',
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ['203.0.113.10', '8.8.8.8', '2606:4700::1111'])
      expect(isBlockedAddress(ip), ip).toBe(false);
    expect(checkTargetUrl('http://example.com', { allowHttp: false })).toBe('scheme');
    expect(checkTargetUrl('https://localhost/x', { allowHttp: false })).toBe('blocked_host');
  });

  it('signs and verifies with either secret and rejects stale timestamps', () => {
    const a = 'whsec_' + Buffer.from('a'.repeat(32)).toString('base64');
    const b = 'whsec_' + Buffer.from('b'.repeat(32)).toString('base64');
    const ts = 1_800_000_000;
    const header = signatureHeader([a, b], 'evt_1', ts, '{}');
    for (const s of [a, b]) {
      expect(
        verifySignature([s], { id: 'evt_1', timestamp: String(ts), signature: header }, '{}', ts),
      ).toBe(true);
    }
    expect(
      verifySignature(
        [a],
        { id: 'evt_1', timestamp: String(ts), signature: header },
        '{}',
        ts + 301,
      ),
    ).toBe(false);
  });

  it('seals secrets, selects fields and matches wildcards', () => {
    const vault = createSecretVault('k');
    expect(vault.open(vault.seal('whsec_x'))).toBe('whsec_x');
    expect(selectFields({ id: 1, a: 2, lines: [{ sku: 's', q: 1 }] }, ['lines.sku'])).toEqual({
      id: 1,
      lines: [{ sku: 's' }],
    });
    expect(subscriptionMatches('order.*', 'order.fulfillment.created')).toBe(true);
    expect(subscriptionMatches('order.fulfillment.*', 'order.paid')).toBe(false);
  });

  it('delivers a sensitive event only to an exact subscription (F14 §10.1)', () => {
    const sensitive = { sensitive: true };
    const type = 'customer.password_reset_requested';
    expect(subscriptionMatches('customer.*', type, sensitive)).toBe(false);
    expect(subscriptionMatches('*', type, sensitive)).toBe(false);
    expect(subscriptionMatches(type, type, sensitive)).toBe(true);
    expect(subscriptionMatches('customer.*', type)).toBe(true);
  });

  it('does not follow redirects', async () => {
    const server = createServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader('location', 'http://127.0.0.1:1/');
      res.end('moved');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    const result = await httpSend({
      url: new URL(`http://hooks.test:${String(port)}/`),
      address: '127.0.0.1',
      headers: {},
      body: '{}',
      timeoutMs: 2000,
    });
    server.close();
    expect(result.status).toBe(302);
  });
});
