import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { VatRegistry, VatRegistryAnswer } from '../src/taxes/vat.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F12.4 VAT validation and reverse charge: a valid FR buyer VAT ID makes a PL sale reverse
 * charged with the consultation number as evidence (AC-F12-05); domestic B2B is taxed (AC-F12-06);
 * VIES down with `charge_tax` charges VAT and keeps the check for an hour (AC-F12-07). The VIES
 * client is a fake: tests never call the real service.
 */

type Result = { status: number; body: Json };
type Validation = {
  vat_id: string;
  status: string;
  source: string;
  consultation_number: string | null;
  checked_at: string;
  expires_at: string;
  cached: boolean;
};
type Line = {
  tax_scheme: string;
  tax_amount: string;
  total_net: string;
  total_gross: string;
  tax_breakdown: { reverse_charge: Record<string, unknown> | null };
};

const answers = new Map<string, VatRegistryAnswer>();
const asked: { prefix: string; number: string; requester: unknown }[] = [];
const registry: VatRegistry = {
  check: (request) => {
    asked.push({ prefix: request.prefix, number: request.number, requester: request.requester });
    return Promise.resolve(
      answers.get(`${request.prefix}${request.number}`) ?? {
        available: true,
        valid: false,
        name: null,
        address: null,
        consultationNumber: null,
      },
    );
  },
};
const valid = (name: string, consultation: string): VatRegistryAnswer => ({
  available: true,
  valid: true,
  name,
  address: '1 Rue de Test, Paris',
  consultationNumber: consultation,
});

let app: CatalogApp;
let admin: string;
let channel: { uuid: string; id: string };

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'POST' | 'PATCH', path: string, body: Json) =>
  app.call(admin, method, path, body);

async function line(country: string, vatId?: string): Promise<Line> {
  const result = ok<{ lines: Line[] }>(
    await call('POST', '/tax/calculate', {
      channel_id: channel.id,
      address: { country },
      lines: [{ id: 'l1', tax_class_id: 'standard', total: '123.00' }],
      ...(vatId ? { vat_id: vatId } : {}),
    }),
  );
  return result.lines[0] as Line;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'vat-validation', taxes: { vat: registry } });
  channel = await app.seedChannel('PLV', 'EUR');
  admin = await app.seedKey(['taxes:read', 'taxes:write', 'taxes:exempt']);
  ok(
    await call('PATCH', '/tax-configuration', {
      origin_country: 'PL',
      vat_registrations: [{ country: 'PL', vat_id: 'PL5260250995' }],
    }),
  );
  ok(await call('POST', '/tax-rate/prefill-eu', { overwrite: true }));
}, 240_000);
afterAll(() => app.stop());

describe('reverse charge (BR-F12-21)', () => {
  it('AC-F12-05: a valid FR VAT ID reverse-charges a PL sale with the consultation number', async () => {
    answers.set('FR40303265045', valid('ACME SAS', 'WAPIAAAAZ4x1'));
    const result = await line('FR', 'fr 40 303.265-045');
    expect(result).toMatchObject({
      tax_scheme: 'reverse_charge',
      tax_amount: '0.00',
      total_net: '100.00',
      total_gross: '100.00',
    });
    expect(result.tax_breakdown.reverse_charge).toMatchObject({
      vat_id: 'FR40303265045',
      consultation_number: 'WAPIAAAAZ4x1',
    });
    // The store's PL registration is the VIES requester.
    expect(asked.at(-1)).toMatchObject({
      prefix: 'FR',
      requester: { prefix: 'PL', number: '5260250995' },
    });
    // Without the VAT ID the same sale is an OSS (destination) sale.
    expect((await line('FR')).tax_scheme).not.toBe('reverse_charge');
  });

  it('AC-F12-06: domestic B2B with a valid PL VAT ID is taxed at 23 %', async () => {
    answers.set('PL1234567890', valid('Firma Sp. z o.o.', 'WAPIPL'));
    const result = await line('PL', 'PL1234567890');
    expect(result).toMatchObject({ tax_scheme: 'domestic', tax_amount: '23.00' });
  });

  it('a VAT ID of another country than the destination does not reverse-charge', async () => {
    answers.set('DE123456789', valid('GmbH', 'WAPIDE'));
    expect((await line('FR', 'DE123456789')).tax_scheme).not.toBe('reverse_charge');
  });

  it('AC-F12-07: VIES down with charge_tax charges VAT and keeps the check for an hour', async () => {
    answers.set('IT12345678901', { available: false, reason: 'MS_UNAVAILABLE' });
    const result = await line('IT', 'IT12345678901');
    expect(result.tax_scheme).not.toBe('reverse_charge');
    expect(result.tax_amount).not.toBe('0.00');
    const history = ok<{ items: Validation[] }>(
      await call('POST', '/vat/history', { vat_id: 'IT12345678901' }),
    );
    const latest = history.items[0];
    expect(latest?.status).toBe('unavailable');
    const window = Date.parse(latest?.expires_at ?? '') - Date.parse(latest?.checked_at ?? '');
    expect(window).toBe(60 * 60 * 1000);
  });

  it('accept_format_valid reverse-charges while VIES is down', async () => {
    ok(
      await call('PATCH', '/tax-configuration', {
        vat_validation_unavailable_policy: 'accept_format_valid',
      }),
    );
    answers.set('ES12345678Z', { available: false, reason: 'TIMEOUT' });
    expect((await line('ES', 'ES12345678Z')).tax_scheme).toBe('reverse_charge');
    ok(
      await call('PATCH', '/tax-configuration', {
        vat_validation_unavailable_policy: 'charge_tax',
      }),
    );
  });
});

describe('vat.validate (§8.8)', () => {
  it('reuses a valid answer, rejects bad formats without asking VIES, and records overrides', async () => {
    answers.set('NL123456789B01', valid('BV', 'WAPINL'));
    const first = ok<Validation>(await call('POST', '/vat/validate', { vat_id: 'NL123456789B01' }));
    expect(first).toMatchObject({ status: 'valid', source: 'vies', cached: false });
    const calls = asked.length;
    const second = ok<Validation>(
      await call('POST', '/vat/validate', { vat_id: 'nl123456789b01' }),
    );
    expect(second.cached).toBe(true);
    expect(asked.length).toBe(calls);

    const bad = ok<Validation>(await call('POST', '/vat/validate', { vat_id: 'DE12' }));
    expect(bad.status).toBe('format_invalid');
    expect(asked.length).toBe(calls);

    const overridden = ok<Validation>(
      await call('POST', '/vat/override', {
        vat_id: 'NL123456789B01',
        status: 'invalid',
        note: 'Company struck off the register',
      }),
    );
    expect(overridden).toMatchObject({ status: 'invalid', source: 'manual' });
    const missingNote = await call('POST', '/vat/override', {
      vat_id: 'NL123456789B01',
      status: 'valid',
    });
    expect(errorOf(missingNote)?.field).toBe('note');
    const events = await app.eventsOf('vat_number.validated');
    expect(events.map((row) => (row.data as Json)['vat_id'])).toContain('…9B01');
  });
});
