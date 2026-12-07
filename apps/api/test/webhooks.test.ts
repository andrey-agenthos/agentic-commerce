/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures read rows they just created */
import { eventRegistry, encodePublicId, type EventEnvelope } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import {
  createSecretVault,
  dispatchDue,
  expirePausedDeliveries,
  fanOutEvent,
  nextDelayMs,
  runPendingReplayJobs,
  verifySignature,
  type Sender,
} from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F04.9 and F04.10: endpoints, fan-out, shaping, signing, SSRF, retries, disable, replay. */

const vault = createSecretVault('test-key');
const TYPE = 'webtest.order_paid';
let app: CatalogApp;
let admin: string;
let responder: (url: string) => number = () => 200;
const sent: { headers: Record<string, string>; body: string; address: string }[] = [];
const send: Sender = (req) => {
  sent.push({ headers: req.headers, body: req.body, address: req.address });
  return Promise.resolve({ status: responder(req.url.href), headers: {}, body: 'ok' });
};
let resolved = '203.0.113.10';
let skew = 0;
const clock = () => new Date(Date.now() + skew);

const call = (m: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: Json) =>
  app.call(admin, m, url, body);
const ok = (r: { status: number; body: Json }, status = 200) => {
  expect(r.status, JSON.stringify(r.body)).toBe(status);
  return r.body;
};

const deps = () => ({
  vault,
  send,
  resolve: () => Promise.resolve([resolved]),
  now: clock,
  random: () => 0.5,
});

function envelope(channel: string, sequence = 1, subject = newId()): EventEnvelope {
  return {
    id: newId(),
    type: TYPE,
    schema_version: 1,
    occurred_at: new Date().toISOString(),
    organization_id: app.orgId,
    environment_id: app.env.id,
    actor: { type: 'system', id: null },
    subject: { type: 'order', id: subject },
    sequence,
    subject_sequence: sequence,
    channel_id: null,
    data: { id: 'ord_1', number: '1042', channel: { slug: channel }, extra: 'x' },
    changes: null,
    correlation_id: null,
    causation_id: null,
    is_test: false,
  };
}

const deliveries = (endpointId: string) =>
  app.inEnvironment(() =>
    db
      .select()
      .from(schema.webhookDelivery)
      .where(sql`webhook_endpoint_id = ${endpointId}`)
      .orderBy(schema.webhookDelivery.created_at),
  );
const rawEndpoint = (id: string) =>
  app.inEnvironment(async () => {
    const [row] = await db
      .select()
      .from(schema.webhookEndpoint)
      .where(sql`id = ${id}`);
    return row!;
  });
const uuid = (publicId: string) => publicId.slice(4) && require_decode(publicId);
import { decodePublicId } from '@commerce/contracts';
function require_decode(publicId: string): string {
  return decodePublicId('whe', publicId) as string;
}

async function endpoint(extra: Json = {}) {
  const body = ok(
    await call('POST', '/webhook-endpoint', {
      name: `ep ${newId()}`.slice(0, 40),
      target_url: 'https://hooks.example.test/in',
      subscriptions: [{ event_type: TYPE }],
      ...extra,
    }),
    201,
  );
  return { body, id: uuid(body['id'] as string) };
}

beforeAll(async () => {
  eventRegistry.define({
    type: TYPE,
    emitterModule: 'F04',
    subjectType: 'order',
    description: 'test',
    data: z.object({ id: z.string() }).loose(),
    sample: { id: 'ord_sample' },
    requiredPermission: 'webhooks:read',
  });
  app = await startCatalogApp({
    slug: 'webhooks',
    webhooks: { vault, send, resolve: () => Promise.resolve([resolved]) },
  });
  admin = await app.seedKey([
    'webhooks:read',
    'webhooks:write',
    'webhooks:delete',
    'webhooks:replay',
  ]);
}, 120_000);
afterAll(async () => {
  await app.stop();
});

describe('endpoints', () => {
  it('creates, hides the secret, reveals and rotates it', async () => {
    const { body } = await endpoint();
    expect(String(body['secret'])).toMatch(/^whsec_/);
    const got = ok(await call('GET', `/webhook-endpoint/${String(body['id'])}`));
    expect(got['secret']).toBeUndefined();
    const revealed = ok(
      await call('POST', `/webhook-endpoint/${String(body['id'])}/reveal-secret`),
    );
    expect(revealed['secret']).toBe(body['secret']);
    const rotated = ok(
      await call('POST', `/webhook-endpoint/${String(body['id'])}/rotate-secret`, {
        overlap: 'PT1H',
      }),
    );
    expect(rotated['secret']).not.toBe(body['secret']);
    const both = ok(await call('POST', `/webhook-endpoint/${String(body['id'])}/reveal-secret`));
    expect(both['previous_secret']).toBe(body['secret']);
  });

  it('rejects private targets, reserved headers and unknown event types', async () => {
    const bad = (extra: Json) =>
      call('POST', '/webhook-endpoint', {
        name: 'x',
        target_url: 'https://hooks.example.test/in',
        subscriptions: [{ event_type: TYPE }],
        ...extra,
      });
    expect((await bad({ target_url: 'https://10.0.0.5/x' })).status).toBe(422);
    expect((await bad({ target_url: 'http://hooks.example.test/x' })).status).toBe(422);
    expect((await bad({ custom_headers: { 'webhook-id': 'x' } })).status).toBe(422);
    expect((await bad({ subscriptions: [{ event_type: 'nope.nothing' }] })).status).toBe(422);
  });

  it('pauses, resumes and deletes', async () => {
    const { body } = await endpoint();
    const id = String(body['id']);
    expect(ok(await call('POST', `/webhook-endpoint/${id}/pause`))['status']).toBe('paused');
    expect((await call('POST', `/webhook-endpoint/${id}/pause`)).status).toBe(409);
    expect(ok(await call('POST', `/webhook-endpoint/${id}/resume`))['status']).toBe('active');
    ok(await call('DELETE', `/webhook-endpoint/${id}`));
    expect((await call('GET', `/webhook-endpoint/${id}`)).status).toBe(404);
  });
});

describe('fan-out and delivery', () => {
  it('AC-F04-19/20: filter and field selection', async () => {
    const { id } = await endpoint({
      fields: ['id', 'number'],
      subscriptions: [{ event_type: TYPE, filter: { 'data.channel.slug': { eq: 'pl' } } }],
    });
    expect((await fanOutEvent(envelope('de'))).created).toBeGreaterThanOrEqual(0);
    const pl = envelope('pl');
    await fanOutEvent(pl);
    await fanOutEvent(pl); // consumer retry creates nothing new
    const rows = await deliveries(id);
    expect(rows).toHaveLength(1);
    expect((rows[0]!.payload as { data: Json }).data).toEqual({ id: 'ord_1', number: '1042' });
  });

  it('AC-F04-21/26: signature (two during rotation) and SSRF block', async () => {
    const created = await endpoint();
    const id = created.id;
    const old = String(created.body['secret']);
    const rotated = ok(
      await call('POST', `/webhook-endpoint/${String(created.body['id'])}/rotate-secret`, {
        overlap: 'PT24H',
      }),
    );
    await fanOutEvent(envelope('pl'));
    sent.length = 0;
    await dispatchDue(deps());
    const mineId = encodePublicId('whd', (await deliveries(id))[0]!.id);
    const mine = sent.find((x) => x.headers['webhook-delivery'] === mineId)!;
    expect(mine.headers['webhook-signature']!.split(' ')).toHaveLength(2);
    for (const secret of [old, String(rotated['secret'])]) {
      expect(
        verifySignature(
          [secret],
          {
            id: mine.headers['webhook-id']!,
            timestamp: mine.headers['webhook-timestamp']!,
            signature: mine.headers['webhook-signature']!,
          },
          mine.body,
        ),
      ).toBe(true);
    }
    // SSRF: the host now resolves to 10.0.0.5, so nothing is sent.
    resolved = '10.0.0.5';
    await fanOutEvent(envelope('pl'));
    sent.length = 0;
    await dispatchDue(deps());
    resolved = '203.0.113.10';
    expect(sent).toHaveLength(0);
    const [d] = (await deliveries(id)).filter((x) => x.last_error_kind === 'ssrf_blocked');
    expect(d?.status).toBe('retrying');
  });

  it('AC-F04-22: retry schedule with ±20 % jitter and failure after attempt 7', () => {
    const minutes = [1, 5, 30, 120, 360, 900];
    minutes.forEach((m, i) => {
      expect(nextDelayMs(i + 1, () => 0.5)).toBe(m * 60_000);
      expect(nextDelayMs(i + 1, () => 0)).toBe(m * 60_000 * 0.8);
    });
    expect(nextDelayMs(7)).toBeNull();
  });

  it('retries a 500 until attempt 7, then fails and tracks health', async () => {
    const { id } = await endpoint();
    responder = () => 500;
    await fanOutEvent(envelope('pl'));
    for (let i = 0; i < 7; i += 1) {
      skew += 16 * 3_600_000;
      await dispatchDue(deps());
    }
    const [d] = await deliveries(id);
    expect(d?.status).toBe('failed');
    expect(d?.attempt_count).toBe(7);
    const row = await rawEndpoint(id);
    expect(row.consecutive_failures).toBe(1);
    expect(row.failure_notified_level).toBe(1);
    responder = () => 200;
  });

  it('AC-F04-23: auto-disable after 72 h and 20 failures, notifying once per level', async () => {
    const notified: (number | string)[] = [];
    const { id } = await endpoint();
    responder = () => 500;
    const d = {
      ...deps(),
      notifier: {
        notify: (n: { level: number | string }) => {
          notified.push(n.level);
          return Promise.resolve();
        },
      },
    };
    await app.inEnvironment(() =>
      db
        .update(schema.webhookEndpoint)
        .set({
          consecutive_failures: 19,
          failing_since: new Date(Date.now() + skew - 73 * 3_600_000),
          failure_notified_level: 2,
        })
        .where(sql`id = ${id}`),
    );
    await app.inEnvironment(() =>
      db.insert(schema.webhookDelivery).values({
        webhook_endpoint_id: id,
        kind: 'event',
        event_type: TYPE,
        payload: {},
        payload_bytes: 2,
        attempt_count: 6,
        status: 'retrying',
        next_attempt_at: new Date(0),
      }),
    );
    await dispatchDue(d);
    const row = await rawEndpoint(id);
    expect(row.status).toBe('disabled');
    expect(row.disabled_reason).toBe('auto_failure');
    expect(notified).toContain(3);
    expect((await app.eventsOf('webhook_endpoint.disabled')).length).toBeGreaterThan(0);
    responder = () => 200;
  });

  it('AC-F04-25: 410 disables immediately', async () => {
    const { id } = await endpoint();
    responder = () => 410;
    await fanOutEvent(envelope('pl'));
    await dispatchDue(deps());
    const row = await rawEndpoint(id);
    expect(row.status).toBe('disabled');
    expect(row.disabled_reason).toBe('gone_410');
    responder = () => 200;
  });

  it('AC-F04-24: re-enable with replay re-matches events since disabled_at', async () => {
    const { id, body } = await endpoint();
    const event = envelope('pl');
    const eventId = event.id;
    await app.inEnvironment(async () => {
      await db
        .update(schema.webhookEndpoint)
        .set({
          status: 'disabled',
          disabled_reason: 'manual',
          disabled_at: new Date(Date.now() - 60_000),
        })
        .where(sql`id = ${id}`);
      await db.execute(sql`insert into domain_event (id, organization_id, environment_id, type, actor_type, subject_type, subject_id, subject_sequence, data, payload_bytes)
        values (${eventId}::uuid, ${app.orgId}::uuid, ${app.env.id}::uuid, ${TYPE}, 'system', 'order', ${event.subject.id}::uuid, 1, ${JSON.stringify(event.data)}::jsonb, 10)`);
    });
    const re = ok(await call('POST', `/webhook-endpoint/${String(body['id'])}/reenable`, {}));
    expect(re['replay_job_id']).toBeTruthy();
    await runPendingReplayJobs();
    sent.length = 0;
    await dispatchDue(deps());
    const rows = await deliveries(id);
    expect(rows.some((r) => r.kind === 'replay' && r.domain_event_id === eventId)).toBe(true);
    expect(sent.length).toBeGreaterThan(0);
  });

  it('strict ordering holds later events behind an unresolved earlier one', async () => {
    const { id } = await endpoint({ strict_ordering: true });
    const subject = newId();
    responder = () => 500;
    await fanOutEvent(envelope('pl', 1, subject));
    await fanOutEvent(envelope('pl', 2, subject));
    await dispatchDue(deps());
    const rows = await deliveries(id);
    expect(rows.map((r) => r.status).sort()).toEqual(['blocked', 'retrying']);
    responder = () => 200;
  });

  it('send_test waits for the response; paused deliveries expire; replay of a delivery', async () => {
    const { id, body } = await endpoint();
    const res = ok(
      await call('POST', `/webhook-endpoint/${String(body['id'])}/send-test`, { event_type: TYPE }),
    );
    expect(res['status']).toBe('succeeded');
    const sim = ok(
      await call('POST', '/webhook/simulate', { endpoint_id: body['id'], event_type: TYPE }),
    );
    expect(sim['matched_subscriptions']).toEqual([TYPE]);
    await call('POST', `/webhook-endpoint/${String(body['id'])}/pause`);
    await fanOutEvent(envelope('pl'));
    await app.inEnvironment(() =>
      db
        .update(schema.webhookDelivery)
        .set({ created_at: new Date(Date.now() - 80 * 3_600_000) })
        .where(sql`webhook_endpoint_id = ${id} and kind = 'event'`),
    );
    expect(await expirePausedDeliveries()).toBeGreaterThan(0);
    const failed = (await deliveries(id)).find((r) => r.status === 'failed')!;
    const retry = ok(
      await call('POST', `/webhook-delivery/${encodePublicId('whd', failed.id)}/retry`),
    );
    expect(retry['kind']).toBe('replay');
  });
});
/* eslint-enable @typescript-eslint/no-non-null-assertion -- end of the fixture section */
