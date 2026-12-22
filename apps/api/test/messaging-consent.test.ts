import { decodePublicId, encodePublicId } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  expirePendingConsents,
  handleSmsKeyword,
  marketingConsentGiven,
  type ConsentActor,
} from '../src/automations/consent.js';
import { signConsentToken } from '../src/automations/consent-tokens.js';
import {
  F14CustomerDirectory,
  resolveAutomationDependencies,
  type ConsentConfirmationRequest,
} from '../src/automations/ports.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.8 consent, subscription topics and suppression (§5.23–5.26, §7.7, §8.11, §9.8, §9.10,
 * §9.11): topics, capture and double opt-in (AC-F19-49), one-click unsubscribe (AC-F19-43),
 * the preference center, suppression and SMS keywords (AC-F19-51). No message is really sent:
 * the confirmation port is a fake.
 */

const KEY = 'test-messaging-token-key-0123456789abcdef';
const sent: ConsentConfirmationRequest[] = [];
let now = new Date('2026-12-10T10:00:00Z');
const options = {
  messagingTokenKey: KEY,
  trackingHost: 't.platform.test',
  now: () => now,
  consentNotifications: {
    sendConfirmation: (request: ConsentConfirmationRequest) =>
      Promise.resolve(void sent.push(request)),
  },
};
const deps = () => resolveAutomationDependencies(options);
const system: ConsentActor = {
  requestId: 'req_test',
  principal: { actor: { type: 'system', id: null } },
};

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

let app: CatalogApp;
let admin: string;
let support: string;
let pk: string;
let ip = 10;
let sequence = 0;
const newEmail = () => `shopper.${String((sequence += 1))}.${String(Date.now())}@example.com`;

async function sf(path: string, body?: Json, method: 'POST' | 'GET' = 'POST'): Promise<Result> {
  const response = await app.app.inject({
    method,
    url: `/storefront/api${path}`,
    remoteAddress: `198.51.100.${String((ip += 1) % 250)}`,
    headers: { host: '127.0.0.1', authorization: `Bearer ${pk}` },
    ...(body ? { payload: body } : {}),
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

async function customer(fields: Json = {}): Promise<{ id: string; uuid: string; email: string }> {
  const email = newEmail();
  const made = ok<{ id: string }>(
    await app.call(admin, 'POST', '/customer', { email, first_name: 'Ana', ...fields }),
    201,
  );
  return { id: made.id, uuid: decodePublicId('cus', made.id) as string, email };
}

type Consent = { channel: string; topic_key: string | null; status: string; source: string };
const consents = async (customerId: string) =>
  ok<{ items: Consent[] }>(await app.call(admin, 'GET', `/consent?customer_id=${customerId}`))
    .items;

const changedEvents = async (customerUuid: string) =>
  (await app.eventsOf('messaging.consent.changed'))
    .map((row) => row.data as Json)
    .filter((data) => data['customer_id'] === encodePublicId('cus', customerUuid));

const tracking = (method: 'GET' | 'POST', path: string, headers: Record<string, string> = {}) =>
  app.app.inject({
    method,
    url: path,
    remoteAddress: '203.0.113.77',
    headers: { host: 't.platform.test', ...headers },
  });

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'messaging-consent', automations: options });
  admin = await app.seedKey([
    'customers:read',
    'customers:write',
    'messages:read',
    'messages:configure',
    'messages:manage_consent',
    'messages:manage_suppressions',
  ]);
  support = await app.seedKey(['customers:read']);
  pk = await publishable();
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('subscription topics (§5.23)', () => {
  it('seeds the system topics and manages custom ones with translations and order', async () => {
    const listed = ok<{ items: { key: string; is_system: boolean; sort: number }[] }>(
      await app.call(admin, 'GET', '/subscription-topic'),
    );
    expect(listed.items.map((t) => t.key)).toEqual([
      'newsletter',
      'promotions',
      'product_updates',
      'back_in_stock',
      'loyalty',
      'reviews_feedback',
    ]);
    expect(listed.items.every((t) => t.is_system)).toBe(true);

    const vip = ok<{ id: string; sort: number; translations: Json[]; version: number }>(
      await app.call(admin, 'POST', '/subscription-topic', {
        key: 'vip_offers',
        name: 'VIP offers',
        channels: ['email', 'sms'],
        translations: [{ locale: 'bs', name: 'VIP ponude' }],
      }),
      201,
    );
    expect(vip.sort).toBe(6);
    expect(vip.translations).toEqual([{ locale: 'bs', name: 'VIP ponude', description: null }]);
    expect(
      errorOf(
        await app.call(admin, 'POST', '/subscription-topic', { key: 'vip_offers', name: 'Again' }),
      )?.code,
    ).toBe('UNIQUE');

    const updated = ok<{ description: string; requires_double_opt_in: boolean }>(
      await app.call(admin, 'PATCH', `/subscription-topic/${vip.id}`, {
        description: 'Only for members',
        requires_double_opt_in: true,
        expected_version: vip.version,
      }),
    );
    expect(updated).toMatchObject({
      description: 'Only for members',
      requires_double_opt_in: true,
    });

    const reordered = ok<{ items: { key: string }[] }>(
      await app.call(admin, 'POST', '/subscription-topic/reorder', { ids: [vip.id] }),
    );
    expect(reordered.items[0]?.key).toBe('vip_offers');

    ok(await app.call(admin, 'POST', `/subscription-topic/${vip.id}/archive`, {}));
    const active = ok<{ items: { key: string }[] }>(
      await app.call(admin, 'GET', '/subscription-topic'),
    );
    expect(active.items.map((t) => t.key)).not.toContain('vip_offers');
    ok(await app.call(admin, 'POST', `/subscription-topic/${vip.id}/archive`, { archived: false }));
    expect(
      ok<{ key: string }>(await app.call(admin, 'GET', '/subscription-topic/key:vip_offers')).key,
    ).toBe('vip_offers');
    expect(
      (await app.call(support, 'POST', '/subscription-topic', { key: 'x', name: 'X' })).status,
    ).toBe(403);
  });
});

describe('capture and double opt-in (§8.11.1)', () => {
  it('subscribes a new email at once and creates its guest profile', async () => {
    const email = newEmail();
    const answer = ok<{ status: string }>(
      await sf('/consent/subscribe', {
        email,
        topic_keys: ['newsletter'],
        consent_text: 'Send me the newsletter.',
      }),
    );
    expect(answer.status).toBe('subscribed');
    const found = ok<{ items: { id: string }[] }>(
      await app.call(admin, 'GET', `/customer?search=${encodeURIComponent(email)}`),
    );
    const id = found.items[0]?.id as string;
    const rows = await consents(id);
    expect(rows.map((r) => [r.topic_key, r.status, r.source])).toEqual([
      [null, 'subscribed', 'signup_form'],
      ['newsletter', 'subscribed', 'signup_form'],
    ]);
    const history = ok<{ items: { consent_text: string; ip_address: string }[] }>(
      await app.call(admin, 'GET', `/consent/history?customer_id=${id}`),
    );
    expect(history.items).toHaveLength(2);
    expect(history.items[0]?.consent_text).toBe('Send me the newsletter.');
    // Subscribing again changes nothing.
    ok(await sf('/consent/subscribe', { email, consent_text: 'Again.' }));
    expect(
      ok<{ items: unknown[] }>(await app.call(admin, 'GET', `/consent/history?customer_id=${id}`))
        .items,
    ).toHaveLength(2);
    expect(
      await app.inEnvironment(() =>
        marketingConsentGiven(decodePublicId('cus', id) as string, 'email', null),
      ),
    ).toBe(true);
  });

  it('AC-F19-49: a German shopper stays pending until the confirmation link is clicked', async () => {
    const before = sent.length;
    const email = newEmail();
    const answer = ok<{ status: string }>(
      await sf('/consent/subscribe', {
        email,
        country: 'DE',
        topic_keys: ['promotions'],
        consent_text: 'Ja, ich möchte Angebote erhalten.',
      }),
    );
    expect(answer.status).toBe('pending_confirmation');
    expect(sent).toHaveLength(before + 1);
    const request = sent.at(-1) as ConsentConfirmationRequest;
    expect(request.address).toBe(email);
    expect(request.topicKeys).toEqual(['promotions']);
    expect(request.confirmUrl).toBe(`https://t.platform.test/confirm/${request.token}`);
    // Within 24 h no second confirmation goes out.
    ok(await sf('/consent/subscribe', { email, country: 'DE', consent_text: 'Again.' }));
    expect(sent).toHaveLength(before + 1);

    const id = request.customerId;
    const pending = await consents(encodePublicId('cus', id));
    expect(pending.every((row) => row.status === 'pending_confirmation')).toBe(true);
    expect(await app.inEnvironment(() => marketingConsentGiven(id, 'email', null))).toBe(false);

    const page = await tracking('GET', `/confirm/${request.token}`, {
      'user-agent': 'Mozilla/5.0 Confirm',
    });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('Your subscription is confirmed');
    const confirmed = await consents(encodePublicId('cus', id));
    expect(confirmed.map((r) => [r.topic_key, r.status])).toEqual([
      [null, 'subscribed'],
      ['promotions', 'subscribed'],
    ]);
    const proof = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.messagingConsent)
        .where(sql`${schema.messagingConsent.customer_id} = ${id}`),
    );
    for (const row of proof) {
      expect(row.double_opt_in_confirmed_at?.toISOString()).toBe(now.toISOString());
      expect(row.ip_address).toBe('203.0.113.77');
      expect(row.user_agent).toBe('Mozilla/5.0 Confirm');
    }
    const history = ok<{ items: { source: string; new_status: string; user_agent: string }[] }>(
      await app.call(admin, 'GET', `/consent/history?customer_id=${encodePublicId('cus', id)}`),
    );
    expect(history.items).toContainEqual(
      expect.objectContaining({
        source: 'double_opt_in',
        new_status: 'subscribed',
        user_agent: 'Mozilla/5.0 Confirm',
      }),
    );
    // The storefront operation answers the same, idempotently.
    expect(
      ok<{ status: string }>(await sf('/consent/confirm', { token: request.token })).status,
    ).toBe('subscribed');
    expect(errorOf(await sf('/consent/confirm', { token: `${request.token}x` }))?.code).toBe(
      'CONSENT_TOKEN_INVALID',
    );
  });

  it('BR-F19-74: unconfirmed double opt-ins go back to not_set after 7 days', async () => {
    const email = newEmail();
    ok(await sf('/consent/subscribe', { email, country: 'AT', consent_text: 'Ja.' }));
    const request = sent.at(-1) as ConsentConfirmationRequest;
    const saved = now;
    now = new Date(now.getTime() + 8 * 24 * 3600 * 1000);
    try {
      expect(
        await app.inEnvironment(() => expirePendingConsents(deps(), app.env.id)),
      ).toBeGreaterThanOrEqual(1);
      const rows = await consents(encodePublicId('cus', request.customerId));
      expect(rows.map((r) => [r.status, r.source])).toEqual([['not_set', 'double_opt_in_expired']]);
      expect(errorOf(await sf('/consent/confirm', { token: request.token }))?.code).toBe(
        'CONSENT_TOKEN_INVALID',
      );
    } finally {
      now = saved;
    }
  });

  it('needs an address for the channel', async () => {
    const shopper = await customer();
    expect(
      errorOf(
        await app.call(admin, 'POST', '/consent/update', {
          customer_id: shopper.id,
          channel: 'sms',
          status: 'subscribed',
          source_detail: 'Asked in store',
        }),
      )?.code,
    ).toBe('CONSENT_ADDRESS_MISSING');
    expect(
      errorOf(await sf('/consent/subscribe', { channel: 'sms', consent_text: 'SMS please' }))?.code,
    ).toBe('CONSENT_ADDRESS_MISSING');
  });
});

describe('AC-F19-43 one-click unsubscribe (RFC 8058)', () => {
  it('unsubscribes the topic within a second, without login, and emits the event', async () => {
    const shopper = await customer();
    ok(
      await app.call(admin, 'POST', '/consent/update', {
        customer_id: shopper.id,
        channel: 'email',
        status: 'subscribed',
        source_detail: 'Signed paper form',
      }),
    );
    const token = signConsentToken(KEY, {
      k: 'u',
      e: app.env.id,
      c: shopper.uuid,
      ch: 'email',
      t: await topicUuid('promotions'),
    });
    const started = Date.now();
    const response = await tracking('POST', `/u/${token}`, {
      'content-type': 'application/x-www-form-urlencoded',
    });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    const rows = await consents(shopper.id);
    expect(rows.find((r) => r.topic_key === 'promotions')).toMatchObject({
      status: 'unsubscribed',
      source: 'list_unsubscribe',
    });
    expect(rows.find((r) => r.topic_key === null)?.status).toBe('subscribed');
    const events = await changedEvents(shopper.uuid);
    expect(events).toContainEqual(
      expect.objectContaining({
        topic_key: 'promotions',
        new_status: 'unsubscribed',
        source: 'list_unsubscribe',
      }),
    );
    const promotions = await topicUuid('promotions');
    const newsletter = await topicUuid('newsletter');
    expect(
      await app.inEnvironment(() => marketingConsentGiven(shopper.uuid, 'email', promotions)),
    ).toBe(false);
    expect(
      await app.inEnvironment(() => marketingConsentGiven(shopper.uuid, 'email', newsletter)),
    ).toBe(true);
    // A forged token does nothing.
    expect((await tracking('POST', `/u/${token.slice(0, -2)}xx`)).statusCode).toBe(404);
  });

  it('the GET link shows a page with a preferences link, or redirects a headless store', async () => {
    const shopper = await customer();
    const token = signConsentToken(KEY, { k: 'u', e: app.env.id, c: shopper.uuid, ch: 'email' });
    const page = await tracking('GET', `/u/${token}`);
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('You have been unsubscribed');
    const prefLink = /href="\/preferences\/([^"]+)"/.exec(page.body)?.[1] as string;
    expect(prefLink).toBeTruthy();
    expect((await consents(shopper.id))[0]).toMatchObject({
      topic_key: null,
      status: 'unsubscribed',
      source: 'unsubscribe_link',
    });
    const hosted = await tracking('GET', `/preferences/${prefLink}`);
    expect(hosted.statusCode).toBe(200);
    expect(hosted.body).toContain('Newsletter');

    ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        preference_center: {
          mode: 'headless',
          headless_url: 'https://shop.example.ba/preferences',
          show_global_unsubscribe: true,
          logo_asset_id: null,
          accent_color: '#111111',
        },
      }),
    );
    try {
      const redirected = await tracking('GET', `/u/${token}`);
      expect(redirected.statusCode).toBe(302);
      expect(redirected.headers.location).toMatch(
        /^https:\/\/shop\.example\.ba\/preferences\?token=v1\./,
      );
    } finally {
      ok(
        await app.call(admin, 'PATCH', '/automation-settings', {
          preference_center: {
            mode: 'hosted',
            headless_url: null,
            show_global_unsubscribe: true,
            logo_asset_id: null,
            accent_color: '#111111',
          },
        }),
      );
    }
  });

  it('the storefront operation unsubscribes from all marketing with scope all', async () => {
    const shopper = await customer();
    const token = signConsentToken(KEY, {
      k: 'u',
      e: app.env.id,
      c: shopper.uuid,
      ch: 'email',
      t: await topicUuid('newsletter'),
    });
    const answer = ok<{ unsubscribed: Json[] }>(
      await sf('/consent/unsubscribe', { token, scope: 'all' }),
    );
    expect(answer.unsubscribed).toEqual([{ channel: 'email', topic_key: null }]);
    expect(
      errorOf(await sf('/consent/unsubscribe', { token: 'v1.abc.defghijklmnopqrstu' }))?.code,
    ).toBe('UNSUBSCRIBE_TOKEN_INVALID');
  });
});

describe('preference center (§8.11.3)', () => {
  it('reads and changes topics with a preferences token', async () => {
    const shopper = await customer({ phone: '+387 65 111 222' });
    const prefToken = signConsentToken(KEY, {
      k: 'p',
      e: app.env.id,
      c: shopper.uuid,
      ch: 'email',
      x: Math.floor(now.getTime() / 1000) + 3600,
    });
    const before = ok<{ channels: Record<string, { address_masked: string; topics: Json[] }> }>(
      await sf('/preferences/get', { pref_token: prefToken }),
    );
    expect(Object.keys(before.channels)).toEqual(['email', 'sms', 'whatsapp', 'viber']);
    expect(before.channels['sms']?.address_masked).toBe('+387 *** *** 222');
    expect(before.channels['email']?.topics).toContainEqual(
      expect.objectContaining({ key: 'newsletter', status: 'not_set' }),
    );

    const after = ok<{
      channels: Record<
        string,
        { global_status: string; topics: { key: string; status: string }[] }
      >;
    }>(
      await sf('/preferences/update', {
        pref_token: prefToken,
        changes: [
          { channel: 'email', topic_key: 'product_updates', status: 'subscribed' },
          { channel: 'email', topic_key: 'promotions', status: 'unsubscribed' },
        ],
      }),
    );
    const email = after.channels['email'];
    expect(email?.global_status).toBe('subscribed');
    const status = (key: string) => email?.topics.find((t) => t.key === key)?.status;
    expect(status('product_updates')).toBe('subscribed');
    expect(status('promotions')).toBe('unsubscribed');
    // Opted-in topics follow the channel-level consent (BR-F19-72).
    expect(status('newsletter')).toBe('subscribed');

    expect(errorOf(await sf('/preferences/get', { pref_token: `${prefToken}x` }))?.code).toBe(
      'PREFERENCE_TOKEN_INVALID',
    );
    expect(errorOf(await sf('/preferences/get', {}))?.code).toBe('PREFERENCE_TOKEN_INVALID');
  });

  it('the hosted page changes topics and carries the store colour (F19.35)', async () => {
    const shopper = await customer();
    const token = signConsentToken(KEY, {
      k: 'p',
      e: app.env.id,
      c: shopper.uuid,
      ch: 'email',
      x: Math.floor(now.getTime() / 1000) + 3600,
    });
    const page = async (query = '') =>
      (await tracking('GET', `/preferences/${token}${query}`)).body;
    const press = (topic: string, status: string) =>
      app.app.inject({
        method: 'POST',
        url: `/preferences/${token}`,
        remoteAddress: '203.0.113.78',
        headers: { host: 't.platform.test', 'content-type': 'application/x-www-form-urlencoded' },
        payload: `channel=email&topic=${topic}&status=${status}`,
      });
    const first = await page();
    expect(first).toContain('<form method="post">');
    expect(first).toContain('border-top:4px solid #');
    expect(first).toMatch(/value="subscribed" aria-describedby="email-product_updates"/);

    const answer = await press('product_updates', 'subscribed');
    expect(answer.statusCode).toBe(303);
    expect(answer.headers['location']).toBe(`/preferences/${token}?saved=1`);
    const after = await page('?saved=1');
    expect(after).toContain('role="status"');
    expect(after).toMatch(/value="unsubscribed" aria-describedby="email-product_updates"/);
    await press('product_updates', 'unsubscribed');
    const rows = await consents(shopper.id);
    expect(rows.find((row) => row.topic_key === 'product_updates')).toMatchObject({
      status: 'unsubscribed',
      source: 'preference_center',
    });
    expect((await press('product_updates', 'admin')).statusCode).toBe(404);
  });
});

describe('suppression (§5.26)', () => {
  it('adds, finds and removes a suppression with a reason', async () => {
    const added = ok<{
      address_hash: string;
      address_masked: string;
      scope: string;
      reason: string;
    }>(
      await app.call(admin, 'POST', '/suppression/add', {
        channel: 'email',
        address: 'Bounce.Me@Example.com',
        note: 'Asked by phone',
      }),
    );
    expect(added).toMatchObject({
      address_masked: 'b***@example.com',
      scope: 'marketing',
      reason: 'manual',
    });
    const again = ok<{ address_hash: string }>(
      await app.call(admin, 'POST', '/suppression/add', {
        channel: 'email',
        address: 'bounce.me@example.com',
        reason: 'hard_bounce',
      }),
    );
    expect(again.address_hash).toBe(added.address_hash);
    const found = ok<{ items: { address_hash: string }[] }>(
      await app.call(admin, 'GET', '/suppression?channel=email&address=bounce.me%40example.com'),
    );
    expect(found.items.map((i) => i.address_hash)).toEqual([added.address_hash]);
    expect(
      errorOf(
        await app.call(admin, 'POST', '/suppression/remove', {
          channel: 'email',
          address_hash: added.address_hash,
        }),
      )?.field,
    ).toBe('removal_reason');
    const removed = ok<{ is_active: boolean; removal_reason: string }>(
      await app.call(admin, 'POST', '/suppression/remove', {
        channel: 'email',
        address_hash: added.address_hash,
        removal_reason: 'Typo fixed by the shopper',
      }),
    );
    expect(removed).toMatchObject({
      is_active: false,
      removal_reason: 'Typo fixed by the shopper',
    });
    expect((await app.eventsOf('messaging.suppression.removed')).length).toBeGreaterThan(0);
    expect((await app.call(support, 'GET', '/suppression')).status).toBe(403);
  });

  it('AC-F19-51: STOP unsubscribes SMS marketing and suppresses the number; START reverses it', async () => {
    const shopper = await customer({ phone: '+387 66 555 444' });
    ok(
      await app.call(admin, 'POST', '/consent/update', {
        customer_id: shopper.id,
        channel: 'sms',
        status: 'subscribed',
        source_detail: 'Loyalty card form',
      }),
    );
    const directory = new F14CustomerDirectory();
    const stop = await app.inEnvironment(() =>
      handleSmsKeyword(deps(), app.env.id, system, directory, {
        from: '+38766555444',
        body: ' stop ',
      }),
    );
    expect(stop).toBe('stop');
    expect((await consents(shopper.id)).find((r) => r.channel === 'sms')).toMatchObject({
      status: 'unsubscribed',
      source: 'sms_keyword',
    });
    const suppressed = ok<{ items: { reason: string; scope: string; is_active: boolean }[] }>(
      await app.call(admin, 'GET', '/suppression?channel=sms&address=%2B38766555444'),
    );
    expect(suppressed.items).toEqual([
      expect.objectContaining({ reason: 'stop_keyword', scope: 'marketing', is_active: true }),
    ]);

    const start = await app.inEnvironment(() =>
      handleSmsKeyword(deps(), app.env.id, system, directory, {
        from: '+38766555444',
        body: 'START',
      }),
    );
    expect(start).toBe('start');
    expect((await consents(shopper.id)).find((r) => r.channel === 'sms')?.status).toBe(
      'subscribed',
    );
    expect(
      ok<{ items: unknown[] }>(
        await app.call(admin, 'GET', '/suppression?channel=sms&address=%2B38766555444'),
      ).items,
    ).toEqual([]);
    expect(
      await app.inEnvironment(() =>
        handleSmsKeyword(deps(), app.env.id, system, directory, {
          from: '+38766555444',
          body: 'Hvala!',
        }),
      ),
    ).toBeNull();
  });
});

async function topicUuid(key: string): Promise<string> {
  const topic = ok<{ id: string }>(await app.call(admin, 'GET', `/subscription-topic/key:${key}`));
  return decodePublicId('stp', topic.id) as string;
}
