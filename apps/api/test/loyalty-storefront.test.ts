import { db, newId, runInScope, schema } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F20.10 storefront, part 1 (§9.6): the program as the shop shows it, joining (opt-in), my
 * summary with the value of my points, my history with public notes only, and leaving.
 */

const PASSWORD = 'Plavi konj 2026!';
let app: CatalogApp;
let admin: string;
let pk: string;
let channelId: string;
let ip = 20;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const call = (method: 'GET' | 'POST', url: string, body?: Json) =>
  app.call(admin, method, url, body);

async function sf(path: string, token?: string, body?: Json, method: 'GET' | 'POST' = 'POST') {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: {
      host: '127.0.0.1',
      authorization: `Bearer ${pk}`,
      ...(token ? { 'x-customer-token': token } : {}),
    },
    ...(body === undefined ? {} : { payload: body }),
  });
  return { status: response.statusCode, body: response.json<Json>() };
}

async function shopper(email: string): Promise<{ id: string; token: string }> {
  const made = ok<{ customer: { id: string } }>(
    await sf('/customer/register', undefined, { email, password: PASSWORD, channel: channelId }),
  );
  const requested = (await app.eventsOf('customer.confirmation_requested'))
    .map((row) => row.data as Json)
    .find((data) => data['customer_id'] === made.customer.id || data['id'] === made.customer.id);
  const confirmed = ok<{ tokens: { token: string } }>(
    await sf('/customer/confirm-account', undefined, { token: requested?.['token'] }),
  );
  return { id: made.customer.id, token: confirmed.tokens.token };
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'loyalty-storefront' });
  admin = await app.seedKey(['loyalty:read', 'loyalty:write', 'loyalty:adjust_points']);
  const channel = await app.seedChannel('LOYS', 'BAM');
  channelId = channel.id;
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
  pk = generated.token;
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('F20.10 storefront loyalty', () => {
  it('shows the program, lets a shopper join, see and spend nothing, and leave', async () => {
    expect(
      errorOf(await sf(`/loyalty/program?channel=${channelId}`, undefined, undefined, 'GET'))?.code,
    ).toBe('LOYALTY_PROGRAM_INACTIVE');
    ok(
      await call('POST', '/loyalty/program', {
        name: 'Olymp Club',
        points_name: 'Bodovi',
        points_name_singular: 'Bod',
        enrollment_mode: 'opt_in',
        liability_currency: 'BAM',
        liability_point_value_amount: '0.01',
        channels: [
          { channel_id: channelId, point_value_amount: '0.02', earn_points_per_unit: '2' },
        ],
      }),
      201,
    );
    ok(await call('POST', '/loyalty/program/activate', {}));
    ok(
      await call('POST', '/loyalty/earn-rules', {
        rule_type: 'review',
        name: 'Napiši recenziju',
        award_mode: 'fixed',
        points_fixed: 50,
      }),
      201,
    );
    ok(
      await call('POST', '/loyalty/earn-rules', {
        rule_type: 'signup',
        name: 'Skriveno',
        award_mode: 'fixed',
        points_fixed: 10,
        show_in_storefront: false,
      }),
      201,
    );
    const program = ok<{
      points_name: string;
      earn_rate: Json;
      point_value: Json;
      ways_to_earn: Json[];
    }>(await sf(`/loyalty/program?channel=${channelId}`, undefined, undefined, 'GET'));
    expect(program).toMatchObject({
      points_name: 'Bodovi',
      earn_rate: { points_per_unit: '2.0000', currency: 'BAM' },
      point_value: { currency: 'BAM' },
    });
    expect(
      program.ways_to_earn.map((way) => [way['rule_type'], way['name'], way['points']]),
    ).toEqual([
      ['purchase', null, null],
      ['review', 'Napiši recenziju', 50],
    ]);

    const anna = await shopper(`anna.${String(Date.now())}@example.com`);
    expect(errorOf(await sf('/loyalty/me', undefined, undefined, 'GET'))?.code).toBeDefined();
    expect(errorOf(await sf('/loyalty/me', anna.token, undefined, 'GET'))?.code).toBe(
      'LOYALTY_NOT_MEMBER',
    );
    const joined = ok<{ status: string; balance_available: number }>(
      await sf('/loyalty/me/enroll', anna.token, { accept_terms: true }),
    );
    expect(joined).toMatchObject({ status: 'active', balance_available: 0 });

    ok(
      await call('POST', '/loyalty/points/adjust', {
        customer_id: anna.id,
        points: 150,
        reason_code: 'goodwill',
        note: 'Hvala na strpljenju',
        is_note_public: true,
      }),
    );
    ok(
      await call('POST', '/loyalty/points/adjust', {
        customer_id: anna.id,
        points: 10,
        reason_code: 'correction',
        note: 'internal',
      }),
    );
    const me = ok<{ balance_available: number; balance_value: Json }>(
      await sf(`/loyalty/me?channel=${channelId}`, anna.token, undefined, 'GET'),
    );
    expect(me).toMatchObject({
      balance_available: 160,
      balance_value: { amount: '3.20', currency: 'BAM' },
    });
    const history = ok<{ items: { points: number; note: string | null }[] }>(
      await sf('/loyalty/me/ledger', anna.token, undefined, 'GET'),
    );
    expect(history.items.map((item) => [item.points, item.note])).toEqual([
      [10, null],
      [150, 'Hvala na strpljenju'],
    ]);

    ok(await sf('/loyalty/me/opt-out', anna.token, { confirm: true }));
    expect(errorOf(await sf('/loyalty/me', anna.token, undefined, 'GET'))?.code).toBe(
      'LOYALTY_NOT_MEMBER',
    );
  });

  it('gives the points of a social follow once and shows what the member may earn (F20.4)', async () => {
    const rule = (body: Json) => call('POST', '/loyalty/earn-rules', body);
    const social = {
      rule_type: 'social_follow',
      name: 'Follow us',
      award_mode: 'fixed',
      points_fixed: 15,
    };
    const refused = errorOf(
      await rule({ ...social, storefront_action: { url: 'javascript:alert(1)' } }),
    );
    expect(refused).toMatchObject({ code: 'LOYALTY_RULE_INVALID', field: 'storefront_action' });
    const action = { url: 'https://instagram.com/club', network: 'instagram', cta: 'Prati nas' };
    const follow = ok<{ id: string }>(await rule({ ...social, storefront_action: action }), 201);
    const birthday = ok<{ id: string }>(
      await rule({
        rule_type: 'birthday',
        name: 'Birthday',
        award_mode: 'fixed',
        points_fixed: 200,
      }),
      201,
    );
    const lana = await shopper('lana@example.com');
    const claim = (id: string) => sf('/loyalty/me/social-follows', lana.token, { rule_id: id });
    expect(errorOf(await claim(follow.id))?.code).toBe('LOYALTY_NOT_MEMBER');
    ok(await sf('/loyalty/me/enroll', lana.token, { accept_terms: true, channel: channelId }));
    const program = ok<{ ways_to_earn: { rule_id: string | null; action: Json | null }[] }>(
      await sf(`/loyalty/program?channel=${channelId}`, undefined, undefined, 'GET'),
    );
    expect(program.ways_to_earn.find((way) => way.rule_id === follow.id)?.action).toEqual(action);
    const me = () =>
      sf(`/loyalty/me?channel=${channelId}`, lana.token, undefined, 'GET').then((result) =>
        ok<Json>(result),
      );
    expect(await me()).toMatchObject({
      earn_preview: { birthday_points: 200 },
      claimed_rule_ids: [],
    });
    const given = ok<{ ledger_entry_id: string | null; points: number }>(await claim(follow.id));
    expect(given.points).toBe(15);
    expect(given.ledger_entry_id).toMatch(/^lle_/);
    expect(ok(await claim(follow.id))).toEqual({ ledger_entry_id: null, points: 0 });
    expect(errorOf(await claim(birthday.id))?.code).toBe('LOYALTY_RULE_INVALID');
    expect(await me()).toMatchObject({ balance_available: 15, claimed_rule_ids: [follow.id] });
  });
});
