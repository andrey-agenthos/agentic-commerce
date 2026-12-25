import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../src/app/api/csp-report/route';
import { contentSecurityPolicy } from '../src/lib/csp';
import { inventoryEntry } from '../src/lib/script-inventory';

// AC-F30-19. The built pages themselves are checked by scripts/check-scripts.ts.

afterEach(() => {
  vi.restoreAllMocks();
});

describe('script inventory (F30 §14, PCI DSS 6.4.3)', () => {
  it('knows the scripts of the page and nothing else', () => {
    expect(inventoryEntry('/_next/static/chunks/a.js')?.id).toBe('app');
    expect(inventoryEntry(null)?.id).toBe('app-data');
    expect(inventoryEntry('https://tags.example.com/_next/static/a.js')).toBeNull();
    expect(inventoryEntry('/other.js')).toBeNull();
  });
});

describe('blocked scripts are reported (F30 §14, PCI DSS 11.6.1)', () => {
  const post = (body: string) =>
    POST(
      new Request('https://pay.example.com/api/csp-report', {
        method: 'POST',
        headers: {
          'content-type': 'application/csp-report',
          'content-length': String(body.length),
        },
        body,
      }),
    );

  it('names the report address in the policy', () => {
    expect(contentSecurityPolicy('n', false)).toContain('report-uri /api/csp-report');
  });

  it('logs the directive and the origin, never the token in the page address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const response = await post(
      JSON.stringify({
        'csp-report': {
          'document-uri': 'https://pay.example.com/env_1/o/secret-token?x=1',
          'effective-directive': 'script-src-elem',
          'blocked-uri': 'https://evil.example.com/skimmer.js?card=1',
        },
      }),
    );
    expect(response.status).toBe(204);
    expect(warn.mock.calls).toEqual([
      [
        JSON.stringify({
          event: 'csp_violation',
          directive: 'script-src-elem',
          blocked: 'https://evil.example.com',
          page: 'order',
        }),
      ],
    ]);
  });

  it('ignores anything that is not a report, and one that is too long', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect((await post('not json')).status).toBe(204);
    expect((await post('{}')).status).toBe(204);
    const long = { 'csp-report': { 'effective-directive': 'x', sample: 'a'.repeat(9_000) } };
    expect((await post(JSON.stringify(long))).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
  });
});
