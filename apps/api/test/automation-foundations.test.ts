import { decodePublicId, MAX_ATTRIBUTE_DEFINITIONS } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enforceEventSchema } from '../src/automations/event.handlers.js';
import { F14CustomerDirectory } from '../src/automations/ports.js';
import { backfillEnvironment } from '../src/automations/store.js';
import { errorOf, startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F19.1 customer data foundations: automation settings (§9.8), profile attribute definitions
 * (§5.5, BR-F19-05/06), the event schema registry and its seeds (§5.6, §8.2.5, AC-F19-05 schema
 * part), person profiles (§9.2, BR-F19-07) and the profile backfill (§5.3).
 */

let app: CatalogApp;
let admin: string;
let configureOnly: string;
let reader: string;

type Result = { status: number; body: Json };
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T = Json>(result: Result, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

let sequence = 0;
const unique = (prefix: string) => `${prefix}${String((sequence += 1))}${String(Date.now())}`;

async function customer(): Promise<string> {
  const made = ok<{ id: string }>(
    await app.call(admin, 'POST', '/customer', { email: `${unique('p')}@example.com` }),
    201,
  );
  return made.id;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'automation-foundations' });
  admin = await app.seedKey([
    'messages:read',
    'messages:configure',
    'automations:read',
    'automations:write',
    'customers:read',
    'customers:write',
  ]);
  configureOnly = await app.seedKey(['messages:read', 'messages:configure']);
  reader = await app.seedKey(['automations:read', 'customers:read']);
}, 180_000);

afterAll(async () => {
  await app.stop();
});

describe('automation settings', () => {
  it('reads the defaults on first use', async () => {
    const settings = ok(await app.call(admin, 'GET', '/automation-settings'));
    expect(settings).toMatchObject({
      tracking_consent_mode: 'required',
      event_retention_days: 395,
      send_time_default_hour: 10,
      one_click_unsubscribe_scope: 'topic',
      default_timezone_fallback: null,
      version: 1,
    });
    expect((settings['quiet_hours'] as Json)['sms']).toMatchObject({
      start: '21:00',
      end: '08:00',
    });
  });

  it('needs automations:write for the tracking fields', async () => {
    const denied = await app.call(configureOnly, 'PATCH', '/automation-settings', {
      tracking_consent_mode: 'implied',
    });
    expect(denied.status).toBe(403);
    const changed = ok(
      await app.call(configureOnly, 'PATCH', '/automation-settings', { send_time_default_hour: 9 }),
    );
    expect(changed['send_time_default_hour']).toBe(9);
    const tracked = ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        tracking_consent_mode: 'implied',
        expected_version: changed['version'],
      }),
    );
    expect(tracked['tracking_consent_mode']).toBe('implied');
  });

  it('rejects a stale version and an unknown timezone', async () => {
    const stale = await app.call(admin, 'PATCH', '/automation-settings', {
      is_marketing_paused: true,
      expected_version: 1,
    });
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    const zone = await app.call(admin, 'PATCH', '/automation-settings', {
      default_timezone_fallback: 'Mars/Olympus',
    });
    expect(errorOf(zone)).toMatchObject({ code: 'INVALID', field: 'default_timezone_fallback' });
    const sarajevo = ok(
      await app.call(admin, 'PATCH', '/automation-settings', {
        default_timezone_fallback: 'Europe/Sarajevo',
      }),
    );
    expect(sarajevo['default_timezone_fallback']).toBe('Europe/Sarajevo');
  });
});

describe('attribute definitions', () => {
  it('seeds the tags attribute', async () => {
    const tags = ok(await app.call(reader, 'GET', '/attribute-definition/tags'));
    expect(tags).toMatchObject({ data_type: 'string_list', status: 'active' });
  });

  it('creates, lists and validates definitions', async () => {
    const created = ok(
      await app.call(admin, 'POST', '/attribute-definition', {
        key: 'skin_type',
        label: 'Skin type',
        data_type: 'enum',
        enum_options: [
          { value: 'oily', label: 'Oily' },
          { value: 'dry', label: 'Dry' },
        ],
      }),
      201,
    );
    expect(created).toMatchObject({ key: 'skin_type', is_type_locked: false, version: 1 });
    const duplicate = await app.call(admin, 'POST', '/attribute-definition', {
      key: 'skin_type',
      label: 'Again',
      data_type: 'string',
    });
    expect(errorOf(duplicate)).toMatchObject({ code: 'UNIQUE', field: 'key' });
    const reserved = await app.call(admin, 'POST', '/attribute-definition', {
      key: 'email',
      label: 'Email',
      data_type: 'string',
    });
    expect(errorOf(reserved)).toMatchObject({ code: 'INVALID', field: 'key' });
    const noOptions = await app.call(admin, 'POST', '/attribute-definition', {
      key: 'shade',
      label: 'Shade',
      data_type: 'enum',
    });
    expect(errorOf(noOptions)).toMatchObject({ code: 'INVALID', field: 'enum_options' });
    const badDefault = await app.call(admin, 'POST', '/attribute-definition', {
      key: 'shoe_size',
      label: 'Shoe size',
      data_type: 'number',
      default_value: 'large',
    });
    expect(errorOf(badDefault)).toMatchObject({ code: 'ATTRIBUTE_TYPE_MISMATCH' });
    const denied = await app.call(reader, 'POST', '/attribute-definition', {
      key: 'quiet',
      label: 'Quiet',
      data_type: 'boolean',
    });
    expect(denied.status).toBe(403);

    const list = ok<{ items: Json[] }>(
      await app.call(reader, 'GET', '/attribute-definition?search=skin'),
    );
    expect(list.items.map((item) => item['key'])).toEqual(['skin_type']);
  });

  it('locks the data type once a profile holds a value (BR-F19-06)', async () => {
    ok(
      await app.call(admin, 'POST', '/attribute-definition', {
        key: 'quiz_score',
        label: 'Quiz score',
        data_type: 'number',
      }),
      201,
    );
    const free = ok(
      await app.call(admin, 'PATCH', '/attribute-definition/quiz_score', { data_type: 'string' }),
    );
    expect(free['data_type']).toBe('string');
    ok(await app.call(admin, 'PATCH', '/attribute-definition/quiz_score', { data_type: 'number' }));
    const person = await customer();
    ok(await app.call(admin, 'POST', `/person/${person}/attributes`, { set: { quiz_score: 7 } }));
    const locked = ok(await app.call(reader, 'GET', '/attribute-definition/quiz_score'));
    expect(locked['is_type_locked']).toBe(true);
    const change = await app.call(admin, 'PATCH', '/attribute-definition/quiz_score', {
      data_type: 'string',
    });
    expect(errorOf(change)).toMatchObject({ code: 'INVALID', field: 'data_type' });
    const relabel = ok(
      await app.call(admin, 'PATCH', '/attribute-definition/quiz_score', { label: 'Score' }),
    );
    expect(relabel['label']).toBe('Score');
  });

  it('archives and enforces the limit of active definitions', async () => {
    ok(
      await app.call(admin, 'POST', '/attribute-definition', {
        key: 'old_flag',
        label: 'Old flag',
        data_type: 'boolean',
      }),
      201,
    );
    const archived = ok(await app.call(admin, 'POST', '/attribute-definition/old_flag/archive'));
    expect(archived['status']).toBe('archived');
    const person = await customer();
    const write = await app.call(admin, 'POST', `/person/${person}/attributes`, {
      set: { old_flag: true },
    });
    expect(errorOf(write)).toMatchObject({ code: 'INVALID', field: 'set.old_flag' });

    const active = await app.inEnvironment(() =>
      db.execute<{ count: number }>(
        sql`select count(*)::int as count from customer_attribute_definition where status <> 'archived'`,
      ),
    );
    const missing = MAX_ATTRIBUTE_DEFINITIONS - (active.rows[0]?.count ?? 0);
    await app.inEnvironment(() =>
      db.insert(schema.customerAttributeDefinition).values(
        Array.from({ length: missing }, (_, index) => ({
          environment_id: app.env.id,
          key: `filler_${String(index)}`,
          label: `Filler ${String(index)}`,
          data_type: 'string' as const,
        })),
      ),
    );
    const over = await app.call(admin, 'POST', '/attribute-definition', {
      key: 'one_too_many',
      label: 'One too many',
      data_type: 'string',
    });
    expect(errorOf(over)?.code).toBe('ATTRIBUTE_LIMIT');
    expect(over.status).toBe(422);
    await app.inEnvironment(() =>
      db.execute(sql`delete from customer_attribute_definition where key like 'filler_%'`),
    );
  });
});

describe('event definitions', () => {
  it('seeds the standard and projected events', async () => {
    const page = ok(await app.call(reader, 'GET', '/event-definition/name:page_viewed'));
    expect(page).toMatchObject({ kind: 'page', is_system: true, display_name: 'Page viewed' });
    expect(
      (page['properties_schema'] as { properties: Record<string, Json> }).properties['path'],
    ).toMatchObject({ type: 'string', required: true });
    const projected = ok<{ items: Json[] }>(
      await app.call(reader, 'GET', '/event-definition?kind=domain_projection&first=100'),
    );
    expect(projected.items.map((item) => item['name'])).toContain('order.created');
    const fixed = await app.call(admin, 'PATCH', '/event-definition/name:page_viewed', {
      properties_schema: { properties: {}, additional_properties: true },
    });
    expect(errorOf(fixed)).toMatchObject({ code: 'INVALID', field: 'properties_schema' });
  });

  it('validates against the schema (AC-F19-05 schema part)', async () => {
    const created = ok(
      await app.call(admin, 'POST', '/event-definition', {
        name: 'quiz_completed',
        display_name: 'Quiz completed',
        enforcement: 'reject',
        properties_schema: {
          properties: {
            score: { type: 'number', required: true, min: 0, max: 100 },
            quiz: { type: 'enum', values: ['skin', 'hair'] },
          },
          additional_properties: false,
        },
      }),
      201,
    );
    expect(created['id']).toMatch(/^evd_/);
    expect(created['kind']).toBe('custom');

    const missing = ok(
      await app.call(reader, 'POST', `/event-definition/${String(created['id'])}/validate`, {
        properties: { quiz: 'skin', colour: 'red' },
      }),
    );
    expect(missing).toMatchObject({
      valid: false,
      outcome: 'rejected',
      missing: ['score'],
      unknown: ['colour'],
    });
    const mismatched = ok(
      await app.call(reader, 'POST', '/event-definition/name:quiz_completed/validate', {
        properties: { score: 'high', quiz: 'nails' },
      }),
    );
    expect(mismatched['mismatched']).toEqual([
      { property: 'quiz', expected: 'enum' },
      { property: 'score', expected: 'number' },
    ]);
    const accepted = ok(
      await app.call(reader, 'POST', '/event-definition/name:quiz_completed/validate', {
        properties: { score: 80 },
      }),
    );
    expect(accepted).toMatchObject({ valid: true, outcome: 'accepted' });

    // The guard ingestion (F19.2) calls: a rejected payload is TRACK_SCHEMA_MISMATCH.
    const row = await app.inEnvironment(async () => {
      const [found] = await db
        .select()
        .from(schema.eventDefinition)
        .where(sql`${schema.eventDefinition.name} = 'quiz_completed'`);
      return found;
    });
    if (!row) throw new Error('quiz_completed is missing');
    let error: unknown;
    try {
      enforceEventSchema(row, { quiz: 'skin' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({
      status: 422,
      items: [{ code: 'TRACK_SCHEMA_MISMATCH', details: { missing: ['score'] } }],
    });
    const warned = enforceEventSchema({ ...row, enforcement: 'warn' }, { quiz: 'skin' });
    expect(warned.outcome).toBe('warning');
  });

  it('reserves dotted names, blocks and unblocks', async () => {
    const dotted = await app.call(admin, 'POST', '/event-definition', {
      name: 'order.created',
      display_name: 'Mine',
    });
    expect(errorOf(dotted)?.code).toBe('TRACK_RESERVED_NAME');
    const blocked = ok(
      await app.call(admin, 'POST', '/event-definition/name:quiz_completed/block'),
    );
    expect(blocked['status']).toBe('blocked');
    const again = ok(await app.call(admin, 'POST', '/event-definition/name:quiz_completed/block'));
    expect(again['version']).toBe(blocked['version']);
    const unblocked = ok(
      await app.call(admin, 'POST', '/event-definition/name:quiz_completed/unblock'),
    );
    expect(unblocked['status']).toBe('active');
  });
});

describe('person profile', () => {
  it('reads a profile with defaults and writes typed attributes', async () => {
    const id = await customer();
    const person = ok(await app.call(reader, 'GET', `/person/${id}`));
    expect(person['customer_id']).toBe(id);
    expect(person['profile']).toMatchObject({ engagement_status: 'new', attributes: {} });

    const mismatch = await app.call(admin, 'POST', `/person/${id}/attributes`, {
      set: { skin_type: 'greasy' },
    });
    expect(errorOf(mismatch)).toMatchObject({
      code: 'ATTRIBUTE_TYPE_MISMATCH',
      field: 'set.skin_type',
    });
    const unknown = await app.call(admin, 'POST', `/person/${id}/attributes`, {
      set: { favourite_colour: 'red' },
    });
    expect(errorOf(unknown)).toMatchObject({ code: 'INVALID', field: 'set.favourite_colour' });
    const trait = await app.call(admin, 'POST', `/person/${id}/attributes`, {
      unset: ['traits.rfm_segment'],
    });
    expect(errorOf(trait)).toMatchObject({ code: 'INVALID', field: 'traits.rfm_segment' });

    const written = ok(
      await app.call(admin, 'POST', `/person/${id}/attributes`, {
        set: { skin_type: 'oily', tags: ['vip'] },
      }),
    );
    const profile = written['profile'] as Json;
    expect(profile['attributes']).toEqual({ skin_type: 'oily', tags: ['vip'] });
    const updated = ok(
      await app.call(admin, 'POST', `/person/${id}/attributes`, {
        set: { skin_type: 'dry' },
        unset: ['tags'],
        expected_version: profile['version'],
      }),
    );
    expect((updated['profile'] as Json)['attributes']).toEqual({ skin_type: 'dry' });
    const events = (await app.eventsOf('profile.updated')).filter(
      (event) => (event.data as Json)['customer_id'] === id,
    );
    expect(events.map((event) => (event.data as Json)['changes'])).toEqual([
      { 'custom.skin_type': [null, 'oily'], 'custom.tags': [null, ['vip']] },
      { 'custom.skin_type': ['oily', 'dry'], 'custom.tags': [['vip'], null] },
    ]);
    const denied = await app.call(reader, 'POST', `/person/${id}/attributes`, {
      set: { skin_type: 'oily' },
    });
    expect(denied.status).toBe(403);
  });

  it('marks test profiles and finds people by email', async () => {
    const id = await customer();
    const person = ok(await app.call(reader, 'GET', `/person/${id}`));
    const email = (person['customer'] as Json)['email'] as string;
    const marked = ok(
      await app.call(admin, 'POST', `/person/${id}/set-test-profile`, { is_test_profile: true }),
    );
    expect((marked['profile'] as Json)['is_test_profile']).toBe(true);
    const byEmail = ok(
      await app.call(reader, 'GET', `/person/${encodeURIComponent(`email:${email}`)}`),
    );
    expect((byEmail['profile'] as Json)['is_test_profile']).toBe(true);
    const missing = await app.call(reader, 'GET', '/person/cus_0000000000000000000000');
    expect(missing.status).toBe(404);
  });

  it('backfills the profiles of customers that have none (§5.3)', async () => {
    const ids = [await customer(), await customer()].map(
      (id) => decodePublicId('cus', id) as string,
    );
    await app.inEnvironment(() =>
      db.execute(
        sql`delete from customer_profile where customer_id = any(${`{${ids.join(',')}}`}::uuid[])`,
      ),
    );
    const created = await app.inEnvironment(() =>
      backfillEnvironment(app.env.id, new F14CustomerDirectory()),
    );
    expect(created).toBeGreaterThanOrEqual(2);
    const rows = await app.inEnvironment(() =>
      db.execute<{ customer_id: string }>(
        sql`select customer_id from customer_profile where customer_id = any(${`{${ids.join(',')}}`}::uuid[])`,
      ),
    );
    expect(rows.rows).toHaveLength(2);
    const again = await app.inEnvironment(() =>
      backfillEnvironment(app.env.id, new F14CustomerDirectory()),
    );
    expect(again).toBe(0);
  });
});
