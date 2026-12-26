import { encodePublicId } from '@commerce/contracts';
import { db, eq, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { exemptionExpiryTick } from '../src/taxes/exemptions.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F12.5 tax exemptions: a customer's resale exemption for Texas makes every line exempt there and
 * nowhere else (AC-F12-12); group exemptions by tax class and shipping; the review lifecycle of
 * certificates shoppers submit (BR-F12-32); the nightly expiry (BR-F12-33).
 */

type Result = { status: number; body: Json };
type Exemption = { id: string; status: string; valid_until: string | null };
type Line = { tax_scheme: string; tax_amount: string };

const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channel: { uuid: string; id: string };
let sequence = 0;
const unique = (prefix: string) => `${prefix}.${String((sequence += 1))}.${String(Date.now())}`;

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: Json) =>
  app.call(admin, method, path, body);

async function sf(path: string, body: Json | undefined, token?: string, method = 'POST') {
  const response = await app.app.inject({
    method: method as 'POST',
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((sequence += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token ? { 'x-customer-token': token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function publishable(): Promise<string> {
  const generated = generateToken('publishable', 'live');
  await runInScope({ kind: 'organization', organizationId: app.orgId }, () =>
    db.insert(schema.apiKey).values({
      id: newId(),
      organization_id: app.orgId,
      store_id: app.env.storeId,
      environment_id: app.env.id,
      kind: 'publishable',
      mode: 'live',
      name: `storefront-${generated.hint}`,
      token_prefix: generated.prefix as 'pk_live_',
      token_hint: generated.hint,
      secret_hash: null,
      hash_key_id: null,
      publishable_token: generated.token,
      permissions: null,
      status: 'active',
    }),
  );
  return generated.token;
}

async function shopper(): Promise<{ token: string; id: string }> {
  const email = `${unique('shopper')}@example.com`;
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', { email, password: PASSWORD, channel: channel.id }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', { token: requested?.['token'] }),
  );
  return { token: confirmed.tokens.token, id: made.customer.id };
}

async function customer(): Promise<string> {
  return ok<{ id: string }>(
    await call('POST', '/customer', { email: `${unique('c')}@example.com` }),
    201,
  ).id;
}

const exempt = async (body: Json) =>
  ok<Exemption>(await call('POST', '/tax-exemption', { reason: 'resale', ...body }), 201);

/** `tax.calculate` for one standard line (and optional shipping) to a US state. */
async function calc(state: string, customerId?: string, extra: Json = {}) {
  return ok<{ lines: Line[]; shipping: Line | null }>(
    await call('POST', '/tax/calculate', {
      channel_id: channel.id,
      address: { country: 'US', country_area: state },
      lines: [{ id: 'l1', tax_class_id: 'standard', total: '100.00' }],
      ...(customerId ? { customer_id: customerId } : {}),
      ...extra,
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'tax-exemptions' });
  channel = await app.seedChannel('USX', 'USD');
  admin = await app.seedKey([
    'taxes:read',
    'taxes:write',
    'taxes:exempt',
    'customers:read',
    'customers:write',
  ]);
  pk = await publishable();
  ok(await call('PATCH', '/tax-configuration', { origin_country: 'US' }));
  ok(
    await call('POST', '/tax-rate/upsert', {
      items: [
        { tax_class_id: 'standard', country_code: 'US', subdivision_code: 'US-TX', rate: '6.25' },
        { tax_class_id: 'standard', country_code: 'US', subdivision_code: 'US-CA', rate: '7.25' },
        { tax_class_id: 'reduced', country_code: 'US', subdivision_code: 'US-CA', rate: '2' },
        { tax_class_id: null, country_code: 'US', subdivision_code: 'US-CA', rate: '7.25' },
      ],
    }),
  );
}, 240_000);
afterAll(() => app.stop());

describe('matching (BR-F12-30)', () => {
  it('AC-F12-12: a resale exemption for Texas exempts every line there, not in California', async () => {
    const c = await customer();
    await exempt({
      subject_type: 'customer',
      customer_id: c,
      countries: ['US'],
      subdivisions: ['US-TX'],
      certificate_number: 'TX-123',
    });
    const texas = await calc('US-TX', c);
    expect(texas.lines[0]).toMatchObject({ tax_scheme: 'exempt', tax_amount: '0.00' });
    const california = await calc('US-CA', c);
    expect(california.lines[0]?.tax_scheme).toBe('domestic');
    expect(california.lines[0]?.tax_amount).not.toBe('0.00');
    // Another shopper pays Texas tax.
    expect((await calc('US-TX', await customer())).lines[0]?.tax_amount).not.toBe('0.00');
  });

  it('applies a group exemption to its tax classes, and to shipping only when asked', async () => {
    const c = await customer();
    const group = ok<{ id: string }>(
      await call('POST', '/customer-group', { name: unique('Resellers') }),
      201,
    );
    ok(await call('POST', `/customer-group/${group.id}/add-members`, { customer_ids: [c] }));
    const classes = ok<{ items: { id: string; code: string }[] }>(
      await call('POST', '/tax-class/list', {}),
    ).items;
    const reduced = classes.find((item) => item.code === 'reduced');
    await exempt({
      subject_type: 'customer_group',
      customer_group_id: group.id,
      reason: 'nonprofit',
      tax_class_ids: [reduced?.id ?? ''],
      applies_to_shipping: false,
    });
    const result = ok<{ lines: (Line & { id: string })[]; shipping: Line | null }>(
      await call('POST', '/tax/calculate', {
        channel_id: channel.id,
        customer_id: c,
        address: { country: 'US', country_area: 'US-CA' },
        lines: [
          { id: 'std', tax_class_id: 'standard', total: '100.00' },
          { id: 'red', tax_class_id: 'reduced', total: '100.00' },
        ],
        shipping: { total: '10.00' },
      }),
    );
    const byId = new Map(result.lines.map((line) => [line.id, line]));
    expect(byId.get('red')?.tax_scheme).toBe('exempt');
    expect(byId.get('std')?.tax_scheme).toBe('domestic');
    expect(result.shipping?.tax_scheme).not.toBe('exempt');
  });

  it('rejects a subject that does not match its id', async () => {
    const wrong = await call('POST', '/tax-exemption', {
      subject_type: 'customer',
      customer_group_id: 'cgr_x',
      reason: 'resale',
    });
    expect(wrong.status).toBe(422);
    const other = await call('POST', '/tax-exemption', {
      subject_type: 'customer',
      customer_id: await customer(),
      reason: 'other',
    });
    expect(errorOf(other)).toMatchObject({ field: 'reason_note', code: 'REQUIRED' });
  });
});

describe('lifecycle (§7.1, BR-F12-32)', () => {
  it('asks a visitor to sign in, and names a stale version', async () => {
    for (const method of ['GET', 'POST']) {
      const refused = await sf(
        '/customer/me/tax-exemptions',
        method === 'POST' ? { reason: 'resale' } : undefined,
        undefined,
        method,
      );
      expect(refused.status).toBe(401);
      expect(refused.body['errors']).toMatchObject([{ code: 'CUSTOMER_TOKEN_INVALID' }]);
    }
    const mine = await exempt({
      subject_type: 'customer',
      customer_id: await customer(),
    });
    const stale = await call('PATCH', `/tax-exemption/${mine.id}`, {
      reason: 'resale',
      expected_version: 99,
    });
    expect(stale.status).toBe(409);
    expect(stale.body['errors']).toMatchObject([{ code: 'CONFLICT', field: 'expected_version' }]);
  });

  it('a submitted certificate applies only once approved, and stops when revoked', async () => {
    const me = await shopper();
    const submitted = ok<Exemption>(
      await sf(
        '/customer/me/tax-exemptions',
        { reason: 'resale', countries: ['US'], certificate_number: 'CA-9' },
        me.token,
      ),
    );
    expect(submitted.status).toBe('pending_review');
    expect((await calc('US-CA', me.id)).lines[0]?.tax_scheme).toBe('domestic');

    const mine = ok<{ items: Exemption[] }>(
      await sf('/customer/me/tax-exemptions', undefined, me.token, 'GET'),
    );
    expect(mine.items.map((item) => item.id)).toEqual([submitted.id]);

    ok(await call('POST', `/tax-exemption/${submitted.id}/approve`, {}));
    expect((await calc('US-CA', me.id)).lines[0]?.tax_scheme).toBe('exempt');

    ok(await call('POST', `/tax-exemption/${submitted.id}/revoke`, { reason: 'Expired permit' }));
    expect((await calc('US-CA', me.id)).lines[0]?.tax_scheme).toBe('domestic');
    const again = await call('POST', `/tax-exemption/${submitted.id}/approve`, {});
    expect(again.status).toBe(409);
    expect(errorOf(again)?.code).toBe('STATE_TRANSITION');
    const edit = await call('PATCH', `/tax-exemption/${submitted.id}`, { certificate_number: 'X' });
    expect(edit.status).toBe(409);
  });

  it('a rejection needs a reason', async () => {
    const me = await shopper();
    const submitted = ok<Exemption>(
      await sf('/customer/me/tax-exemptions', { reason: 'education' }, me.token),
    );
    expect(errorOf(await call('POST', `/tax-exemption/${submitted.id}/reject`, {}))?.code).toBe(
      'REQUIRED',
    );
    const rejected = ok<Exemption & { rejection_reason: string }>(
      await call('POST', `/tax-exemption/${submitted.id}/reject`, { reason: 'Unreadable scan' }),
    );
    expect(rejected).toMatchObject({ status: 'rejected', rejection_reason: 'Unreadable scan' });
  });
});

describe('certificates and filters', () => {
  it('a certificate is an existing file, and is in use while the exemption names it', async () => {
    const c = await customer();
    const file = newId();
    await app.inEnvironment(() =>
      db.insert(schema.asset).values({
        id: file,
        kind: 'document',
        status: 'ready',
        visibility: 'private',
        source: 'upload',
        name: 'Certificate',
        seo_filename: 'certificate',
        extension: 'pdf',
        mime_type: 'application/pdf',
      }),
    );
    const usage = async () => {
      const [row] = await app.inEnvironment(() =>
        db
          .select({ count: schema.asset.usage_count })
          .from(schema.asset)
          .where(eq(schema.asset.id, file)),
      );
      return row?.count;
    };
    const missing = await call('POST', '/tax-exemption', {
      subject_type: 'customer',
      customer_id: c,
      reason: 'resale',
      certificate_asset_id: encodePublicId('ast', newId()),
    });
    expect(missing.status).toBe(422);
    expect(errorOf(missing)).toMatchObject({
      field: 'certificate_asset_id',
      code: 'ASSET_NOT_FOUND',
    });
    const created = await exempt({
      subject_type: 'customer',
      customer_id: c,
      certificate_asset_id: encodePublicId('ast', file),
    });
    expect(await usage()).toBe(1);
    ok(await call('PATCH', `/tax-exemption/${created.id}`, { certificate_asset_id: null }));
    expect(await usage()).toBe(0);
  });

  it('lists one kind', async () => {
    const c = await customer();
    await exempt({ subject_type: 'customer', customer_id: c });
    const verified = await exempt({
      subject_type: 'customer',
      customer_id: c,
      kind: 'reverse_charge',
      reason: 'b2b_verified',
    });
    const found = ok<{ items: Exemption[] }>(
      await call('POST', '/tax-exemption/list', { customer_id: c, kind: 'reverse_charge' }),
    );
    expect(found.items.map((item) => item.id)).toEqual([verified.id]);
  });
});

describe('expiry (BR-F12-33)', () => {
  it('expires past exemptions and warns 7 days ahead; extending reactivates', async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const c = await customer();
    const past = await exempt({
      subject_type: 'customer',
      customer_id: c,
      valid_from: day(-60),
      valid_until: day(-1),
    });
    const ending = await exempt({
      subject_type: 'customer',
      customer_id: c,
      valid_from: day(-60),
      valid_until: day(7),
    });

    await exemptionExpiryTick();
    const expired = ok<Exemption>(await call('GET', `/tax-exemption/${past.id}`));
    expect(expired.status).toBe('expired');
    expect(ok<Exemption>(await call('GET', `/tax-exemption/${ending.id}`)).status).toBe('active');
    const warnings = (await app.eventsOf('tax_exemption.expiring')).map((row) => row.data as Json);
    expect(warnings).toContainEqual(expect.objectContaining({ id: ending.id, days_left: 7 }));
    expect(
      (await app.eventsOf('tax_exemption.expired')).map((row) => (row.data as Json)['id']),
    ).toContain(past.id);

    const extended = ok<Exemption>(
      await call('PATCH', `/tax-exemption/${past.id}`, { valid_until: day(90) }),
    );
    expect(extended.status).toBe('active');

    const soon = ok<{ items: Exemption[] }>(
      await call('POST', '/tax-exemption/list', { customer_id: c, expiring_within_days: 10 }),
    );
    expect(soon.items.map((item) => item.id)).toEqual([ending.id]);
  });
});
