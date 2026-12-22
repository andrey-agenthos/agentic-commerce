import { decodePublicId } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveAutomationDependencies } from '../src/automations/ports.js';
import {
  dispatchTick,
  enqueueMessage,
  MessageDispatcher,
  messageId,
  quietWindowEnd,
  rewriteLinks,
  systemActor,
  type SendRequest,
} from '../src/automations/sending.js';
import { AdapterRegistry, type Adapter } from '../src/integrations/adapters.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.11 the send pipeline and tracking (§8.12.3–8.12.5, §8.13, §9.9, §9.11): eligibility
 * (AC-F19-40, 44, 45, 46), bounces and complaints through the provider webhook (AC-F19-41, 42),
 * List-Unsubscribe (AC-F19-43 on the message), machine opens (AC-F19-48), clicks, inbound SMS
 * keywords, the message log and analytics. The providers are fake F24 adapters: nothing is sent.
 */

const KEY = 'test-messaging-token-key-0123456789abcdef';
let now = new Date('2026-12-10T10:00:00Z');
const sends: { method: string; input: Json }[] = [];
let nextError: { code: string; message: string; retryable: boolean } | null = null;
const fake: Adapter = {
  call(method, _context, input) {
    if (method === 'test_connection') {
      return Promise.resolve({ ok: true, account: { id: 'acct', name: 'Fake' }, warnings: [] });
    }
    if (method === 'health_check') return Promise.resolve({ ok: true });
    if (method === 'create_domain') return Promise.resolve({ status: 'pending', dns_records: [] });
    if (method === 'send_email' || method === 'send_sms') {
      if (nextError) {
        const error = nextError;
        nextError = null;
        return Promise.resolve({ error });
      }
      sends.push({ method, input: input as Json });
      return Promise.resolve({
        provider_message_id: `pm-${String(sends.length)}`,
        accepted: true,
        ...(method === 'send_sms' ? { segments: 1 } : {}),
      });
    }
    if (method === 'verify_webhook') {
      const headers = (input as { headers: Record<string, string> }).headers;
      return Promise.resolve({ valid: headers['x-fake-signature'] === 'ok' });
    }
    if (method === 'parse_webhook') {
      const raw = (input as { raw_body_base64: string }).raw_body_base64;
      return Promise.resolve(JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Json);
    }
    return Promise.resolve({});
  },
};

const options = {
  messagingTokenKey: KEY,
  trackingHost: 't.platform.test',
  now: () => now,
  confirmSubscription: () => Promise.resolve(),
};

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type Msg = Json & {
  id: string;
  status: string;
  drop_reason: string | null;
  scheduled_for: string | null;
  to_address: string | null;
};

let app: CatalogApp;
let admin: string;
let masked: string;
let emailConfig: string;
let smsConfig: string;
let marketingTemplate: string;
let smsTemplate: string;
let promotions: string;
let sequence = 0;

const newEmail = (domain = 'example.com') =>
  `shopper.${String((sequence += 1))}.${String(Date.now())}@${domain}`;
const dispatcher = () => app.app.get(MessageDispatcher, { strict: false });
const env = (kind: 'production' | 'staging' = 'production') => ({
  id: app.env.id,
  organizationId: app.orgId,
  kind,
});

async function customer(fields: Json = {}): Promise<{ id: string; uuid: string; email: string }> {
  const email = newEmail();
  const made = ok<{ id: string }>(
    await app.call(admin, 'POST', '/customer', { email, first_name: 'Ana', ...fields }),
    201,
  );
  return { id: made.id, uuid: decodePublicId('cus', made.id) as string, email };
}

async function subscribe(customerId: string, channel: string, topicId?: string) {
  ok(
    await app.call(admin, 'POST', '/consent/update', {
      customer_id: customerId,
      channel,
      ...(topicId ? { topic_id: topicId } : {}),
      status: 'subscribed',
      source_detail: 'test',
    }),
  );
}

async function queueAndDispatch(
  request: Partial<SendRequest> & { customerId: string },
  kind: 'production' | 'staging' = 'production',
) {
  return app.inEnvironment(async () => {
    const { row } = await enqueueMessage(
      resolveAutomationDependencies(options),
      systemActor(),
      app.env.id,
      {
        channel: 'email',
        messageClass: 'marketing',
        sourceType: 'journey',
        templateId: decodePublicId('tpl', marketingTemplate) as string,
        topicId: decodePublicId('stp', promotions) as string,
        idempotencyKey: `test:${String((sequence += 1))}`,
        ...request,
      },
    );
    await dispatcher().dispatchOne(env(kind), row.id);
    const [after] = await db
      .select()
      .from(schema.message)
      .where(sql`id = ${row.id}`);
    return after as schema.MessageRow;
  });
}

const getMessage = async (id: string, token = admin) =>
  ok<
    Msg & { events: { event_type: string; is_machine_open: boolean | null }[]; body: Json | null }
  >(await app.call(token, 'GET', `/message/${id}`));

async function webhook(config: string, events: Json[], signature = 'ok') {
  return app.app.inject({
    method: 'POST',
    url: `/hooks/messaging/${config}`,
    headers: {
      host: 't.platform.test',
      'content-type': 'text/plain',
      'x-fake-signature': signature,
    },
    payload: JSON.stringify({ events }),
  });
}

async function template(body: Json & { contents: Json; default_locale: string }): Promise<string> {
  const { contents, default_locale, ...rest } = body;
  const made = ok<{ id: string }>(
    await app.call(admin, 'POST', '/template', { name: String(rest['key']), ...rest }),
    201,
  );
  ok(
    await app.call(admin, 'POST', `/template/${made.id}/draft-save`, { default_locale, contents }),
  );
  ok(await app.call(admin, 'POST', `/template/${made.id}/publish`, {}));
  return made.id;
}

beforeAll(async () => {
  const adapters = new AdapterRegistry();
  for (const key of ['amazon_ses', 'twilio_sms']) adapters.register(key, fake);
  app = await startCatalogApp({
    slug: 'message-sending',
    integrations: { adapters },
    automations: options,
  });
  admin = await app.seedKey([
    'templates:read',
    'templates:write',
    'customers:read',
    'customers:write',
    'messages:read',
    'messages:read_content',
    'messages:configure',
    'messages:send_transactional',
    'messages:manage_consent',
    'messages:manage_suppressions',
    'integrations:read',
    'integrations:write',
    'integrations:manage_credentials',
  ]);
  masked = await app.seedKey(['messages:read']);
  const connection = async (definition: string, credentials: Json) =>
    ok<{ id: string }>(
      await app.call(admin, 'POST', '/integration-connection', {
        name: definition,
        definition_key: definition,
        mode: 'live',
        credentials,
      }),
      201,
    ).id;
  const ses = await connection('amazon_ses', {
    access_key_id: 'AKIAFAKE',
    secret_access_key: 'secretfake',
    region: 'eu-central-1',
  });
  const twilio = await connection('twilio_sms', { account_sid: 'ACfake', auth_token: 'tokenfake' });
  emailConfig = ok<{ id: string }>(
    await app.call(admin, 'POST', '/messaging-channel-config', {
      channel: 'email',
      integration_connection_id: ses,
      name: 'SES',
    }),
    201,
  ).id;
  smsConfig = ok<{ id: string }>(
    await app.call(admin, 'POST', '/messaging-channel-config', {
      channel: 'sms',
      integration_connection_id: twilio,
      name: 'Twilio',
    }),
    201,
  ).id;
  ok(
    await app.call(admin, 'POST', '/sender-identity', {
      channel: 'email',
      from_email: 'hello@shop.test',
      from_name: 'Shop',
      channel_config_id: emailConfig,
      is_default: true,
    }),
    201,
  );
  ok(
    await app.call(admin, 'POST', '/sender-identity', {
      channel: 'sms',
      sms_sender: 'SHOPBA',
      sms_sender_type: 'alphanumeric',
      channel_config_id: smsConfig,
      is_default: true,
    }),
    201,
  );
  await app.inEnvironment(() =>
    db.update(schema.senderIdentity).set({ verification_status: 'verified' }),
  );
  marketingTemplate = await template({
    key: 'promo',
    channel: 'email',
    category: 'marketing',
    default_locale: 'en',
    contents: {
      en: {
        subject: 'Hi {{ customer.first_name }}',
        preheader: null,
        body: {
          type: 'code',
          html: '<html><body><p>Sale!</p><a href="https://shop.test/sale?x=1">Shop now</a><a href="https://shop.test/b" data-notrack>Plain</a><p>{{ store.address }} <a href="{{ links.unsubscribe_url }}">Unsubscribe</a></p></body></html>',
        },
        text: null,
      },
    },
  });
  await template({
    key: 'receipt',
    channel: 'email',
    category: 'transactional',
    default_locale: 'en',
    contents: {
      en: {
        subject: 'Order {{ order.number }}',
        preheader: null,
        body: {
          type: 'code',
          html: '<p>Thanks {{ customer.first_name }} for {{ order.number }}</p>',
        },
        text: null,
      },
    },
  });
  smsTemplate = await template({
    key: 'sms_promo',
    channel: 'sms',
    category: 'marketing',
    default_locale: 'en',
    contents: { en: { body: 'Sale today. Reply STOP to opt out.' } },
  });
  const topics = ok<{ items: { id: string; key: string }[] }>(
    await app.call(admin, 'GET', '/subscription-topic'),
  ).items;
  promotions = topics.find((topic) => topic.key === 'promotions')?.id ?? '';
}, 240_000);

afterAll(async () => {
  await app.stop();
});

describe('pure helpers', () => {
  it('rewrites http(s) links with UTM and leaves data-notrack and tracking links alone', () => {
    const out = rewriteLinks(
      '<a href="https://a.test/x?utm_source=keep">A</a><a href="https://a.test/y" data-notrack>B</a><a href="https://t.test/u/abc">U</a><a href="mailto:x@y.z">M</a>',
      {
        trackingBase: 'https://t.test',
        track: true,
        utm: { utm_source: 'shop', utm_medium: 'email' },
        clickToken: (i) => `tok${String(i)}`,
      },
    );
    expect(out.links).toEqual([
      {
        i: 0,
        url: 'https://a.test/x?utm_source=keep&utm_medium=email',
        label: 'A',
        block_id: null,
      },
    ]);
    expect(out.html).toContain('href="https://t.test/c/tok0"');
    expect(out.html).toContain('href="https://a.test/y" data-notrack');
    expect(out.html).toContain('href="mailto:x@y.z"');
  });

  it('finds the end of an overnight quiet window in the recipient zone (AC-F19-45)', () => {
    // 22:30 in Warsaw (UTC+1 in December) → the window ends at 08:00 Warsaw = 07:00 UTC.
    const end = quietWindowEnd(new Date('2026-12-10T21:30:00Z'), 'Europe/Warsaw', {
      enabled: true,
      start: '21:00',
      end: '08:00',
      days: [1, 2, 3, 4, 5, 6, 7],
    });
    expect(end?.toISOString()).toBe('2026-12-11T07:00:00.000Z');
    expect(
      quietWindowEnd(new Date('2026-12-10T12:00:00Z'), 'Europe/Warsaw', {
        enabled: true,
        start: '21:00',
        end: '08:00',
      }),
    ).toBeNull();
  });
});

describe('transactional API sends', () => {
  it('renders, tracks links and opens, sends and logs the message', async () => {
    const shopper = await customer();
    const sent = ok<Msg>(
      await app.call(admin, 'POST', '/message/send-transactional', {
        template_key: 'receipt',
        to: { customer_id: shopper.id },
        data: { order: { number: 'R-1' } },
        idempotency_key: 'order-r1',
      }),
    );
    expect(sent).toMatchObject({ status: 'sent', subject: 'Order R-1', to_address: shopper.email });
    const last = sends.at(-1);
    expect(last).toMatchObject({
      method: 'send_email',
      input: {
        to: [{ email: shopper.email }],
        subject: 'Order R-1',
        from: { email: 'hello@shop.test' },
      },
    });
    expect(String(last?.input['html'])).toContain('https://t.platform.test/o/');
    // Same idempotency key: the same message, nothing sent again.
    const again = ok<Msg>(
      await app.call(admin, 'POST', '/message/send-transactional', {
        template_key: 'receipt',
        to: { customer_id: shopper.id },
        idempotency_key: 'order-r1',
      }),
    );
    expect(again.id).toBe(sent.id);
    const detail = await getMessage(sent.id);
    expect(detail.events.map((e) => e.event_type)).toEqual(['queued', 'sent']);
    expect(String((detail.body as Json)['html'])).toContain('Thanks Ana for R-1');
    // BR-F19-131: masked address and no subject or body without the permissions.
    const limited = await getMessage(sent.id, masked);
    expect(limited.to_address).not.toBe(shopper.email);
    expect(limited.to_address).toContain('***');
    expect(limited.subject).toBeNull();
    expect(limited.body).toBeNull();
    const listed = ok<{ items: Msg[] }>(
      await app.call(admin, 'GET', `/message?customer_id=${shopper.id}`),
    );
    expect(listed.items.map((m) => m.id)).toEqual([sent.id]);
  });

  it('requeues a transient provider error with backoff', async () => {
    const shopper = await customer();
    nextError = { code: 'UNAVAILABLE', message: 'try later', retryable: true };
    const retried = ok<Msg>(
      await app.call(admin, 'POST', '/message/send-transactional', {
        template_key: 'receipt',
        to: { customer_id: shopper.id },
      }),
    );
    expect(retried).toMatchObject({ status: 'queued', attempts: 1, error_code: 'UNAVAILABLE' });
    expect(new Date(retried.scheduled_for ?? 0).getTime() - now.getTime()).toBe(30_000);
  });
});

describe('eligibility (§8.13)', () => {
  it('drops marketing without consent (AC-F19-40) and sends it with consent', async () => {
    const shopper = await customer();
    await subscribe(shopper.id, 'email');
    ok(
      await app.call(admin, 'POST', '/consent/update', {
        customer_id: shopper.id,
        channel: 'email',
        topic_id: promotions,
        status: 'unsubscribed',
        source_detail: 'test',
      }),
    );
    const dropped = await queueAndDispatch({ customerId: shopper.uuid });
    expect(dropped).toMatchObject({ status: 'dropped', drop_reason: 'no_consent' });

    const fan = await customer();
    await subscribe(fan.id, 'email');
    const sent = await queueAndDispatch({ customerId: fan.uuid });
    expect(sent.status).toBe('sent');
    const input = sends.at(-1)?.input ?? {};
    expect((input['headers'] as Json)['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(String(input['html'])).toContain('https://t.platform.test/c/');
    expect(String(input['html'])).toContain('href="https://shop.test/b" data-notrack');
    expect(sent.tracked_links[0]?.url).toContain('utm_medium=email');
  });

  it('caps marketing but not transactional email (AC-F19-44)', async () => {
    const shopper = await customer();
    await subscribe(shopper.id, 'email');
    ok(
      await app.call(admin, 'POST', '/frequency-cap-policy', {
        name: 'Email 3 / 7 days',
        channel: 'email',
        max_messages: 3,
        window_seconds: 7 * 24 * 3600,
      }),
      201,
    );
    for (let i = 0; i < 3; i += 1) {
      expect((await queueAndDispatch({ customerId: shopper.uuid })).status).toBe('sent');
    }
    const fourth = await queueAndDispatch({ customerId: shopper.uuid });
    expect(fourth).toMatchObject({ status: 'dropped', drop_reason: 'frequency_cap' });
    const receipt = ok<Msg>(
      await app.call(admin, 'POST', '/message/send-transactional', {
        template_key: 'receipt',
        to: { customer_id: shopper.id },
      }),
    );
    expect(receipt.status).toBe('sent');
    const caps = ok<{ items: { name: string; is_active: boolean }[] }>(
      await app.call(admin, 'GET', '/frequency-cap-policy'),
    );
    expect(caps.items.map((c) => [c.name, c.is_active])).toEqual([
      // BR-F19-163: a new environment starts with the email cap on.
      ['Email: max 4 / 7 days', true],
      ['SMS: max 2 / 7 days', false],
      ['Push: max 1 / day', false],
      ['Email 3 / 7 days', true],
    ]);
    // Off again so the other tests are not capped.
    await app.inEnvironment(() => db.update(schema.frequencyCapPolicy).set({ is_active: false }));
  });

  it('starts a new environment with marketing email quiet 21:00-08:00 (BR-F19-164)', async () => {
    const settings = ok<{ quiet_hours: Record<string, unknown> }>(
      await app.call(admin, 'GET', '/automation-settings'),
    );
    expect(settings.quiet_hours['email']).toMatchObject({
      enabled: true,
      start: '21:00',
      end: '08:00',
    });
  });

  it('defers SMS in quiet hours to the end of the window (AC-F19-45)', async () => {
    const shopper = await customer({ phone: '+48600100200' });
    await subscribe(shopper.id, 'sms');
    ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        default_timezone_fallback: 'Europe/Warsaw',
        quiet_hours: { sms: { enabled: true, start: '21:00', end: '08:00' } },
      }),
    );
    const saved = now;
    now = new Date('2026-12-10T21:30:00Z');
    try {
      const deferred = await queueAndDispatch({
        customerId: shopper.uuid,
        channel: 'sms',
        templateId: decodePublicId('tpl', smsTemplate) as string,
        topicId: null,
      });
      expect(deferred.status).toBe('scheduled');
      const at = deferred.scheduled_for?.getTime() ?? 0;
      expect(at).toBeGreaterThanOrEqual(Date.parse('2026-12-11T07:00:00Z'));
      expect(at).toBeLessThanOrEqual(Date.parse('2026-12-11T07:15:00Z'));
    } finally {
      now = saved;
    }
  });

  it('blocks non-allow-listed recipients outside production but keeps the preview (AC-F19-46)', async () => {
    ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        sandbox_allowlist: { emails: [], domains: ['shop.pl'], phones: [] },
      }),
    );
    const outsider = await customer();
    await subscribe(outsider.id, 'email');
    const blocked = await queueAndDispatch({ customerId: outsider.uuid }, 'staging');
    expect(blocked).toMatchObject({ status: 'dropped', drop_reason: 'sandbox_blocked' });
    const detail = await getMessage(messageId(blocked.id));
    expect(String((detail.body as Json)['html'])).toContain('Sale!');
  });
});

describe('provider webhooks and tracking', () => {
  async function sentTo(): Promise<schema.MessageRow> {
    const shopper = await customer();
    await subscribe(shopper.id, 'email');
    return queueAndDispatch({ customerId: shopper.uuid });
  }
  const event = (row: schema.MessageRow, type: string, extra: Json = {}) => ({
    type,
    provider_message_id: row.provider_message_id,
    provider_event_id: `${type}-${row.id}`,
    recipient: null,
    occurred_at: now.toISOString(),
    ...extra,
  });

  it('refuses an unsigned webhook', async () => {
    const response = await webhook(emailConfig, [], 'bad');
    expect(response.statusCode).toBe(401);
  });

  it('marks delivery once, then suppresses after a hard bounce (AC-F19-41)', async () => {
    const row = await sentTo();
    const delivered = event(row, 'message.delivered');
    expect((await webhook(emailConfig, [delivered])).statusCode).toBe(200);
    expect((await webhook(emailConfig, [delivered])).statusCode).toBe(200);
    const detail = await getMessage(messageId(row.id));
    expect(detail.status).toBe('delivered');
    expect(detail.events.filter((e) => e.event_type === 'delivered')).toHaveLength(1);

    const bounced = await sentTo();
    await webhook(emailConfig, [
      event(bounced, 'message.bounced', { bounce_type: 'hard', code: '5.1.1' }),
    ]);
    expect((await getMessage(messageId(bounced.id))).status).toBe('bounced');
    const again = await queueAndDispatch({
      customerId: bounced.customer_id as string,
      messageClass: 'transactional',
      topicId: null,
    });
    expect(again).toMatchObject({ status: 'dropped', drop_reason: 'suppressed' });
  });

  it('unsubscribes a complaint from marketing (AC-F19-42)', async () => {
    const row = await sentTo();
    await webhook(emailConfig, [event(row, 'message.complained')]);
    const next = await queueAndDispatch({ customerId: row.customer_id as string });
    expect(next.status).toBe('dropped');
    expect(['suppressed', 'no_consent']).toContain(next.drop_reason);
  });

  it('counts human opens and flags machine opens (AC-F19-48), redirects clicks', async () => {
    const row = await sentTo();
    const html = String(sends.at(-1)?.input['html']);
    const pixel = /https:\/\/t\.platform\.test(\/o\/[^"]+)/.exec(html)?.[1] ?? '';
    const link = /https:\/\/t\.platform\.test(\/c\/[^"]+)/.exec(html)?.[1] ?? '';
    const hit = (url: string, ua: string, ip = '203.0.113.5') =>
      app.app.inject({
        method: 'GET',
        url,
        remoteAddress: ip,
        headers: { host: 't.platform.test', 'user-agent': ua },
      });
    // Apple Mail Privacy Protection: a bare Mozilla UA from Apple's range.
    const machine = await hit(pixel, 'Mozilla/5.0', '17.58.0.1');
    expect(machine.statusCode).toBe(200);
    expect(machine.headers['content-type']).toContain('image/gif');
    now = new Date(now.getTime() + 60_000);
    await hit(pixel, 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15');
    const detail = await getMessage(messageId(row.id));
    expect(detail.open_count).toBe(2);
    expect(detail.first_human_opened_at).not.toBeNull();
    expect(
      detail.events.filter((e) => e.event_type === 'opened').map((e) => e.is_machine_open),
    ).toEqual([true, false]);

    const click = await hit(
      link,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15',
    );
    expect(click.statusCode).toBe(302);
    expect(click.headers['location']).toContain('https://shop.test/sale?x=1');
    expect((await getMessage(messageId(row.id))).click_count).toBe(1);
    expect((await hit('/c/not-a-token', 'x')).statusCode).toBe(404);
    expect((await hit('/o/not-a-token.gif', 'x')).statusCode).toBe(200);
  });

  it('opts out an SMS STOP reply', async () => {
    const shopper = await customer({ phone: '+38761222333' });
    await subscribe(shopper.id, 'sms');
    const response = await webhook(smsConfig, [
      {
        type: 'sms.inbound',
        provider_message_id: null,
        recipient: null,
        occurred_at: now.toISOString(),
        from: '+38761222333',
        body: 'STOP',
      },
    ]);
    expect(response.statusCode).toBe(200);
    const consents = ok<{ items: { channel: string; topic_key: string | null; status: string }[] }>(
      await app.call(admin, 'GET', `/consent?customer_id=${shopper.id}`),
    ).items;
    expect(consents.find((c) => c.channel === 'sms' && c.topic_key === null)?.status).toBe(
      'unsubscribed',
    );
  });

  it('reports the overview and deliverability', async () => {
    const day = now.toISOString().slice(0, 10);
    const overview = ok<{ totals: { sent: number; delivered: number } }>(
      await app.call(admin, 'GET', `/analytics/messaging-overview?from=${day}&to=${day}`),
    );
    expect(overview.totals.sent).toBeGreaterThan(0);
    expect(overview.totals.delivered).toBeGreaterThan(0);
    const deliverability = ok<{ by_provider: { domain_group: string; bounced: number }[] }>(
      await app.call(admin, 'GET', `/analytics/deliverability?from=${day}&to=${day}`),
    );
    expect(
      deliverability.by_provider.find((g) => g.domain_group === 'other')?.bounced,
    ).toBeGreaterThan(0);
  });
});

describe('a message left sending by a crash', () => {
  /** Dispatches up to the provider call, then "crashes": the call is never made or recorded. */
  async function crashed(): Promise<{ id: string; email: string }> {
    const shopper = await customer();
    await subscribe(shopper.id, 'email');
    return app.inEnvironment(async () => {
      const { row } = await enqueueMessage(
        resolveAutomationDependencies(options),
        systemActor(),
        app.env.id,
        {
          channel: 'email',
          messageClass: 'marketing',
          sourceType: 'journey',
          customerId: shopper.uuid,
          templateId: decodePublicId('tpl', marketingTemplate) as string,
          topicId: decodePublicId('stp', promotions) as string,
          idempotencyKey: `test:${String((sequence += 1))}`,
        },
      );
      expect(await dispatcher().dispatchOne(env(), row.id, systemActor(), () => undefined)).toBe(
        'sending',
      );
      return { id: messageId(row.id), email: shopper.email };
    });
  }
  const minutes = (count: number) => new Date(now.getTime() + count * 60_000);

  it('is marked failed after a while and never sent', async () => {
    const { id, email } = await crashed();
    const sentToThem = () =>
      sends.filter((sent) => (sent.input['to'] as { email: string }[])[0]?.email === email);
    now = minutes(14);
    await dispatchTick(dispatcher(), now);
    expect((await getMessage(id)).status).toBe('sending');
    now = minutes(2);
    await dispatchTick(dispatcher(), now);
    const failed = await getMessage(id);
    expect(failed).toMatchObject({ status: 'failed', error_code: 'send_unconfirmed' });
    expect(failed.events.map((e) => e.event_type)).toContain('failed');
    now = minutes(60);
    await dispatchTick(dispatcher(), now);
    expect(sentToThem()).toEqual([]);
    const emitted = (await app.eventsOf('message.failed')).filter(
      (event) => (event.data as { message_id: string }).message_id === id,
    );
    expect(emitted).toHaveLength(1);

    // The provider had it after all: its report corrects the message.
    const response = await webhook(emailConfig, [
      {
        type: 'message.delivered',
        message_id: id,
        provider_message_id: 'pm-late',
        provider_event_id: `late-${id}`,
        recipient: null,
        occurred_at: now.toISOString(),
      },
    ]);
    expect(response.statusCode).toBe(200);
    expect(await getMessage(id)).toMatchObject({ status: 'delivered', error_code: null });
  });
});
