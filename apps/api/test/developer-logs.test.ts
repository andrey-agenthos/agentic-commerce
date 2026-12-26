import type { ConsumerKey, EventEnvelope } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { relayOnce, runConsumerReplays, type EventBus } from '@commerce/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loggedPath, shouldLog } from '../src/developer-logs/request-log.js';
import { Gateway } from '../src/gateway/gateway.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/** F04.23 developer logs: request logs (AC-F04-41, 42), the event explorer, consumer replay (AC-F04-44). */

let app: CatalogApp;
let admin: string;

type Reply = { status: number; headers: Record<string, unknown>; body: Json };

async function call(
  token: string,
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  payload?: Json,
  headers: Record<string, string> = {},
): Promise<Reply> {
  const response = await app.app.inject({
    method,
    url: `/admin/api${url}`,
    remoteAddress: '203.0.113.9',
    headers: { host: '127.0.0.1', authorization: `Bearer ${token}`, ...headers },
    ...(payload ? { payload } : {}),
  });
  return { status: response.statusCode, headers: response.headers, body: response.json<Json>() };
}

const flush = () => app.app.get(Gateway).requestLog.flush();

class RecordingBus implements EventBus {
  readonly published: { consumer: ConsumerKey; envelope: EventEnvelope; jobId?: string }[] = [];
  publish(consumer: ConsumerKey, envelope: EventEnvelope, options: { jobId?: string } = {}) {
    this.published.push({ consumer, envelope, ...options });
    return Promise.resolve();
  }
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'developer-logs' });
  admin = await app.seedKey([
    'developer_logs:read',
    'developer_logs:replay',
    'developer_settings:read',
    'developer_settings:write',
  ]);
}, 120_000);

afterAll(async () => {
  await app.stop();
});

describe('request logs', () => {
  it('logs a failing request with its id and a redacted body (AC-F04-41, AC-F04-42)', async () => {
    const failed = await call(
      admin,
      'PATCH',
      '/developer-settings',
      { password: 'x', email: 'jane@example.com', storefront_cache_ttl_seconds: -5 },
      { 'x-request-id': 'client-123' },
    );
    expect(failed.status).toBe(422);
    const requestId = String(failed.headers['x-request-id']);
    expect(requestId).toMatch(/^req_/);
    await flush();

    const found = await call(admin, 'GET', `/api-request-logs?request_id=${requestId}`);
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    const items = found.body['items'] as Json[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: requestId,
      operation: 'developer_settings.update',
      status_code: 422,
      error_code: 'OUT_OF_RANGE',
      sampled_reason: 'error',
      credential_type: 'restricted',
      client_request_id: 'client-123',
    });
    const byClient = await call(admin, 'GET', '/api-request-logs?client_request_id=client-123');
    expect((byClient.body['items'] as Json[]).map((item) => item['id'])).toEqual([requestId]);

    const detail = await call(admin, 'GET', `/api-request-logs/${requestId}`);
    const body = detail.body['request_body'] as Json;
    expect(body['password']).toBe('[REDACTED]');
    // Personal data is masked for a viewer without read_payloads + customers:read.
    expect(body['email']).toBe('j***@e***.com');
    expect((detail.body['response_body'] as Json)['request_id']).toBe(requestId);
    const stored = await app.inEnvironment(() =>
      db.execute<{ body: Json }>(sql`select request_body as body from api_request_log`),
    );
    expect(JSON.stringify(stored.rows)).not.toContain('"x"');

    const privileged = await app.seedKey([
      'developer_logs:read',
      'developer_logs:read_payloads',
      'customers:read',
    ]);
    const unmasked = await call(privileged, 'GET', `/api-request-logs/${requestId}`);
    expect((unmasked.body['request_body'] as Json)['email']).toBe('jane@example.com');
  });

  it('logs a body with characters the database cannot store', async () => {
    const failed = await call(admin, 'PATCH', '/developer-settings', { note: 'a\u0000b\uD800' });
    expect(failed.status).toBe(422);
    await flush();
    const detail = await call(
      admin,
      'GET',
      `/api-request-logs/${String(failed.headers['x-request-id'])}`,
    );
    expect(detail.body['request_body']).toEqual({ note: 'a\uFFFDb\uFFFD' });
  });

  it('logs every mutation and samples reads (8.20)', async () => {
    await call(admin, 'PATCH', '/developer-settings', { request_log_sample_rate: 0 });
    const read = await call(admin, 'GET', '/developer-settings');
    const write = await call(admin, 'PATCH', '/developer-settings', { mcp_enabled: false });
    await flush();
    const logs = await call(admin, 'GET', '/api-request-logs?operation=developer_settings.get');
    expect((logs.body['items'] as Json[]).map((item) => item['id'])).not.toContain(
      read.headers['x-request-id'],
    );
    const mutation = await call(
      admin,
      'GET',
      `/api-request-logs/${String(write.headers['x-request-id'])}`,
    );
    expect(mutation.body).toMatchObject({ sampled_reason: 'mutation', response_body: null });
    expect(mutation.body['request_body']).toEqual({ mcp_enabled: false });
  });

  it('decides per §8.20 and keeps secrets out of the path', () => {
    const settings = { request_log_debug_until: null, request_log_sample_rate: 0.5 };
    const now = new Date();
    expect(
      shouldLog({ statusCode: 200, read: true, durationMs: 10 }, settings, now, () => 0.9),
    ).toBeNull();
    expect(
      shouldLog({ statusCode: 200, read: true, durationMs: 10 }, settings, now, () => 0.1)?.reason,
    ).toBe('sampled');
    expect(
      shouldLog({ statusCode: 200, read: true, durationMs: 2500 }, settings, now, () => 0.9)
        ?.reason,
    ).toBe('slow');
    const debug = {
      ...settings,
      request_log_debug_until: new Date(now.getTime() + 60_000).toISOString(),
    };
    expect(
      shouldLog({ statusCode: 200, read: true, durationMs: 1 }, debug, now, () => 0.9),
    ).toMatchObject({ reason: 'debug', response: true });
    expect(loggedPath('/a?token=abc&first=10')).toBe('/a?token=%5BREDACTED%5D&first=10');
  });
});

describe('event explorer and consumers', () => {
  it('lists events by type with a wildcard and reads one', async () => {
    const listed = await call(admin, 'GET', '/domain-events?type=developer_settings.*');
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const items = listed.body['items'] as Json[];
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item['type'] === 'developer_settings.updated')).toBe(true);
    const one = await call(admin, 'GET', `/domain-events/${String(items[0]?.['id'])}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ type: 'developer_settings.updated', deliveries: [] });
  });

  it('replays a consumer from yesterday until caught up; automation cannot be replayed (AC-F04-44)', async () => {
    // Give the events their sequence, as the relay does.
    await relayOnce({ bus: new RecordingBus(), consumers: [], minAgeMs: 0 });
    const consumers = await call(admin, 'GET', '/event-consumers');
    const indexer = (consumers.body['items'] as Json[]).find(
      (item) => item['consumer_key'] === 'search_indexer',
    );
    expect(indexer).toMatchObject({ status: 'active', last_sequence: 0 });
    const latest = Number(indexer?.['latest_sequence']);
    expect(latest).toBeGreaterThan(0);

    const yesterday = new Date(Date.now() - 24 * 3600_000).toISOString();
    const replay = await call(admin, 'POST', '/event-consumers/search_indexer/replay', {
      from: yesterday,
    });
    expect(replay.status, JSON.stringify(replay.body)).toBe(200);
    expect(replay.body).toMatchObject({
      consumer_key: 'search_indexer',
      status: 'replaying',
      last_sequence: 0,
      replay_from_sequence: 1,
      replay_to_sequence: latest,
    });

    const refused = await call(admin, 'POST', '/event-consumers/automation/replay', {
      from: yesterday,
    });
    expect(refused.status).toBe(422);
    expect((refused.body['errors'] as Json[])[0]).toMatchObject({
      code: 'INVALID',
      details: { reason: 'not_replayable' },
    });

    const bus = new RecordingBus();
    const handed = await runConsumerReplays({
      bus,
      consumers: [{ key: 'search_indexer', types: '*' }],
    });
    expect(handed).toBe(latest);
    expect(bus.published.every((entry) => entry.jobId?.includes(':replay:'))).toBe(true);
    const after = await call(admin, 'GET', '/event-consumers');
    expect(
      (after.body['items'] as Json[]).find((item) => item['consumer_key'] === 'search_indexer'),
    ).toMatchObject({ status: 'active', replay_from_sequence: null });
  });
});
