import { decodePublicId } from '@commerce/contracts';
import { db, eq, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { promotionScheduler } from '../src/discounts/scheduler.js';
import {
  errorOf,
  errorsOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F13.1 settings and data model, F13.2 predicate validation over the API and F13.3 promotion CRUD,
 * lifecycle, scheduler, events and permissions (AC-F13-03 start, §7.1, §9.1, §9.6, §10, §11).
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let writer: string;
let pl: { uuid: string; id: string };
let de: { uuid: string; id: string };

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const patch = (url: string, body: Json, key = admin) => app.call(key, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
const del = (url: string, body: Json = {}, key = admin) => app.call(key, 'DELETE', url, body);

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};

type PromotionBody = {
  id: string;
  name: string;
  type: string;
  status: string;
  live_status: string;
  end_reason: string | null;
  version: number;
  priority: number;
  channel_ids: string[];
  starts_at: string | null;
  ends_at: string | null;
  rules: {
    id: string;
    reward_type: string;
    reward_value: number | null;
    channels: { channel_id: string; currency: string }[];
    groups: { id: string; label: string }[];
  }[];
  translations: { locale: string; name: string | null }[];
};

const percentRule = (channel: string, extra: Json = {}): Json => ({
  name: 'Twenty percent',
  reward_type: 'item_discount',
  reward_value_type: 'percentage',
  reward_value: 20,
  catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
  channels: [{ channel_id: channel }],
  ...extra,
});
const future = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

async function promotion(extra: Json = {}): Promise<PromotionBody> {
  return ok<PromotionBody>(
    await post('/promotion', {
      name: uniqueName('Promo'),
      type: 'catalogue',
      rules: [percentRule(pl.id)],
      ...extra,
    }),
    201,
  );
}
const activate = (id: string, key = admin) => post(`/promotion/${id}/activate`, {}, key);
const readPromotion = async (id: string) => ok<PromotionBody>(await get(`/promotion/${id}`));
const eventsFor = async (type: string, id: string) =>
  (await app.eventsOf(type)).filter((event) => JSON.stringify(event.data).includes(id));

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'discounts' });
  pl = await app.seedChannel('PL', 'PLN');
  de = await app.seedChannel('DE', 'EUR');
  admin = await app.seedKey([
    'discounts:read',
    'discounts:write',
    'discounts:publish',
    'discounts:delete',
    'settings:write',
    'gift_cards:write',
    'store_credit:write',
  ]);
  await app.inEnvironment(async () => {
    await db
      .insert(schema.environmentLocale)
      .values([{ locale: 'bs', sort_order: 1 }])
      .onConflictDoNothing();
  });
  reader = await app.seedKey(['discounts:read']);
  writer = await app.seedKey(['discounts:read', 'discounts:write', 'settings:write']);
}, 180_000);
afterAll(() => app.stop());

describe('discount settings (F13.1, §9.6)', () => {
  it('returns the defaults before the first update', async () => {
    const settings = ok<Json>(await get('/discount-settings'));
    expect(settings['max_codes_per_checkout']).toBe(1);
    expect(settings['voucher_reservation_ttl_minutes']).toBeGreaterThan(0);
    expect(settings['gift_card_expiry_type']).toBe('never');
    expect(settings['store_credit_enabled']).toBe(true);
    expect(settings['version']).toBeGreaterThanOrEqual(1);
  });

  it('updates fields, bumps the version, audits and emits the event', async () => {
    const before = ok<{ version: number }>(await get('/discount-settings'));
    const updated = ok<{ version: number; near_miss_max_hints: number }>(
      await patch('/discount-settings', {
        near_miss_max_hints: 2,
        keep_inactive_codes_attached: false,
      }),
    );
    expect(updated.near_miss_max_hints).toBe(2);
    expect(updated.version).toBe(before.version + 1);
    expect((await app.eventsOf('discount_settings.updated')).length).toBeGreaterThan(0);
    const audit = await app.inEnvironment(() =>
      db.execute(sql`select 1 from audit_log_entry where resource_type = 'discount_settings'`),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('rejects out of range values and a stale expected_version', async () => {
    const bad = await patch('/discount-settings', { max_codes_per_checkout: 0 });
    expect(bad.status).toBe(422);
    expect(errorOf(bad)?.field).toBe('max_codes_per_checkout');
    const current = ok<{ version: number }>(await get('/discount-settings'));
    const stale = await patch('/discount-settings', {
      near_miss_max_hints: 3,
      expected_version: current.version - 1,
    });
    expect(stale.status).toBe(409);
  });

  it('validates the gift card expiry consistency and the code prefix', async () => {
    expect((await patch('/discount-settings', { gift_card_expiry_type: 'period' })).status).toBe(
      422,
    );
    expect(
      (await patch('/discount-settings', { gift_card_expiry_type: 'fixed_date' })).status,
    ).toBe(422);
    expect(
      (await patch('/discount-settings', { gift_card_code_prefix: 'toolongprefix' })).status,
    ).toBe(422);
    ok(
      await patch('/discount-settings', {
        gift_card_expiry_type: 'period',
        gift_card_expiry_period_value: 12,
        gift_card_expiry_period_unit: 'month',
      }),
    );
    ok(await patch('/discount-settings', { gift_card_expiry_type: 'never' }));
  });

  it('needs the group permission for gift card and store credit fields', async () => {
    const denied = await patch('/discount-settings', { gift_card_require_pin: true }, writer);
    expect(denied.status).toBe(403);
    const deniedCredit = await patch('/discount-settings', { store_credit_enabled: true }, writer);
    expect(deniedCredit.status).toBe(403);
    ok(await patch('/discount-settings', { near_miss_max_hints: 3 }, writer));
    expect((await patch('/discount-settings', { near_miss_max_hints: 3 }, reader)).status).toBe(
      403,
    );
  });
});

describe('promotion create and read (F13.3, §9.1)', () => {
  it('creates a draft with rules, channels and the derived channel list', async () => {
    const made = await promotion({ external_reference: uniqueName('ext'), priority: 10 });
    expect(made.status).toBe('draft');
    expect(made.live_status).toBe('inactive');
    expect(made.id).toMatch(/^prm_/);
    expect(made.rules).toHaveLength(1);
    expect(made.rules[0]?.channels[0]?.currency).toBe('PLN');
    expect(made.channel_ids).toEqual([pl.id]);
    const events = await eventsFor('promotion.created', made.id);
    expect(events).toHaveLength(1);
    const audit = await app.inEnvironment(() =>
      db.execute(
        sql`select 1 from audit_log_entry where resource_type = 'promotion' and action = 'create'`,
      ),
    );
    expect(audit.rows.length).toBeGreaterThan(0);
  });

  it('reads by id and by external reference', async () => {
    const ref = uniqueName('ext-ref');
    const made = await promotion({ external_reference: ref });
    expect((await readPromotion(made.id)).id).toBe(made.id);
    expect((await readPromotion(`ext:${ref}`)).id).toBe(made.id);
    expect((await get('/promotion/ext:missing-ref')).status).toBe(404);
  });

  it('rejects a duplicate external reference', async () => {
    const ref = uniqueName('dup-ext');
    await promotion({ external_reference: ref });
    const sameRef = await post('/promotion', {
      name: uniqueName('Other'),
      type: 'catalogue',
      external_reference: ref,
    });
    expect(sameRef.status).toBe(409);
  });

  it('validates the rule shape per type (BR-F13-05, §5.3)', async () => {
    const noValue = ok<PromotionBody>(
      await post('/promotion', {
        name: uniqueName('NoValue'),
        type: 'catalogue',
        rules: [
          {
            reward_type: 'item_discount',
            reward_value_type: 'percentage',
            catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
            channels: [{ channel_id: pl.id }],
          },
        ],
      }),
      201,
    );
    // The value is only required to activate (BR-F13-07).
    expect((await activate(noValue.id)).status).toBe(422);
    const wrongReward = await post('/promotion', {
      name: uniqueName('WrongReward'),
      type: 'catalogue',
      rules: [
        {
          reward_type: 'shipping_discount',
          catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    expect(wrongReward.status).toBe(422);
    const tooMany = await post('/promotion', {
      name: uniqueName('TooMany'),
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 5,
          channels: [{ channel_id: pl.id }],
        },
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 5,
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    expect(tooMany.status).toBe(422);
  });

  it('accepts a spend-tier order promotion with per channel tiers', async () => {
    const made = ok<PromotionBody>(
      await post('/promotion', {
        name: uniqueName('Tiers'),
        type: 'tiered',
        rules: [
          {
            reward_type: 'subtotal_discount',
            reward_value_type: 'fixed',
            tier_basis: 'subtotal',
            tier_mode: 'all_units',
            channels: [
              {
                channel_id: pl.id,
                tiers: [
                  { threshold: '200', value_type: 'fixed', value: '20' },
                  { threshold: '400', value_type: 'fixed', value: '50' },
                ],
              },
            ],
          },
        ],
      }),
      201,
    );
    expect(made.type).toBe('tiered');
    expect((await activate(made.id)).status).toBe(200);
  });

  it('refuses an unknown channel', async () => {
    const result = await post('/promotion', {
      name: uniqueName('NoChannel'),
      type: 'catalogue',
      rules: [percentRule('chn_0000000000000000000000')],
    });
    expect([404, 422]).toContain(result.status);
  });

  it('lists with filters, search and keyset pagination', async () => {
    const tag = uniqueName('listme');
    for (let at = 0; at < 3; at += 1)
      await promotion({ name: `${tag} ${String(at)}`, priority: 500 + at });
    const search = ok<{ items: PromotionBody[] }>(
      await get(`/promotion?search=${encodeURIComponent(tag)}`),
    );
    expect(search.items).toHaveLength(3);
    const page = ok<{
      items: PromotionBody[];
      page_info: { end_cursor: string | null; has_next_page: boolean };
    }>(await get(`/promotion?search=${encodeURIComponent(tag)}&first=2`));
    expect(page.items).toHaveLength(2);
    expect(page.page_info.has_next_page).toBe(true);
    const rest = ok<{ items: PromotionBody[] }>(
      await get(
        `/promotion?search=${encodeURIComponent(tag)}&first=2&after=${page.page_info.end_cursor ?? ''}`,
      ),
    );
    expect(rest.items).toHaveLength(1);
    const byStatus = ok<{ items: PromotionBody[] }>(
      await get(
        `/promotion?search=${encodeURIComponent(tag)}&filter=${encodeURIComponent('{"status":{"eq":"draft"}}')}`,
      ),
    );
    expect(byStatus.items).toHaveLength(3);
    const byChannel = ok<{ items: PromotionBody[] }>(
      await get(
        `/promotion?search=${encodeURIComponent(tag)}&filter=${encodeURIComponent(JSON.stringify({ channel_id: { eq: de.id } }))}`,
      ),
    );
    expect(byChannel.items).toHaveLength(0);
    const inPl = ok<{ items: PromotionBody[] }>(
      await get(
        `/promotion?search=${encodeURIComponent(tag)}&filter=${encodeURIComponent(JSON.stringify({ channel_id: { eq: pl.id } }))}`,
      ),
    );
    expect(inPl.items).toHaveLength(3);
    const active = ok<{ items: PromotionBody[] }>(
      await get(
        `/promotion?search=${encodeURIComponent(tag)}&filter=${encodeURIComponent('{"status":{"eq":"active"}}')}`,
      ),
    );
    expect(active.items).toHaveLength(0);
  });
});

describe('promotion update (F13.3)', () => {
  it('merges and replaces rules by id and guards expected_version', async () => {
    const made = await promotion();
    const ruleId = made.rules[0]?.id as string;
    const merged = ok<PromotionBody>(
      await patch(`/promotion/${made.id}`, {
        rules: [
          {
            id: ruleId,
            reward_type: 'item_discount',
            reward_value_type: 'percentage',
            reward_value: 30,
            catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
            channels: [{ channel_id: pl.id }],
          },
          percentRule(pl.id, { name: 'Second' }),
        ],
        expected_version: made.version,
      }),
    );
    expect(merged.rules).toHaveLength(2);
    expect(merged.rules.find((rule) => rule.id === ruleId)?.reward_value).toBe(30);
    const replaced = ok<PromotionBody>(
      await patch(`/promotion/${made.id}`, {
        rules: [
          {
            id: ruleId,
            reward_type: 'item_discount',
            reward_value_type: 'percentage',
            reward_value: 10,
            catalogue_predicate: { field: 'on_sale', op: 'eq', value: false },
            channels: [{ channel_id: pl.id }],
          },
        ],
        rules_mode: 'replace',
      }),
    );
    expect(replaced.rules).toHaveLength(1);
    const stale = await patch(`/promotion/${made.id}`, {
      name: uniqueName('x'),
      expected_version: made.version,
    });
    expect(stale.status).toBe(409);
    expect(
      (
        await patch(`/promotion/${made.id}`, {
          rules: [{ id: 'rul_unknown', ...percentRule(pl.id) }],
        })
      ).status,
    ).toBe(422);
  });

  it('keeps the type fixed after the first activation', async () => {
    const made = await promotion();
    ok(await activate(made.id));
    const changed = await patch(`/promotion/${made.id}`, { type: 'order' });
    expect(changed.status).toBe(409);
    expect(errorOf(changed)?.code).toBe('STATE_TRANSITION');
  });

  it('rejects an end before the start', async () => {
    const result = await post('/promotion', {
      name: uniqueName('Window'),
      type: 'catalogue',
      starts_at: future(60),
      ends_at: future(30),
    });
    expect(result.status).toBe(422);
  });
});

describe('promotion lifecycle (§7.1, BR-F13-07)', () => {
  it('lists every activation problem and does not change the status', async () => {
    const empty = await promotion({ rules: [] });
    const result = await activate(empty.id);
    expect(result.status).toBe(422);
    expect(errorsOf(result).length).toBeGreaterThan(0);
    expect((await readPromotion(empty.id)).status).toBe('draft');
  });

  it('refuses an end in the past', async () => {
    const made = await promotion({ ends_at: future(-10) });
    expect((await activate(made.id)).status).toBe(422);
  });

  it('needs discounts:publish to activate', async () => {
    const made = await promotion();
    expect((await activate(made.id, writer)).status).toBe(403);
    expect(
      (
        await post(
          '/promotion',
          {
            name: uniqueName('Act'),
            type: 'catalogue',
            rules: [percentRule(pl.id)],
            activate: true,
          },
          writer,
        )
      ).status,
    ).toBe(403);
  });

  it('activates a draft now, pauses, resumes, ends and archives with one event each', async () => {
    const made = await promotion();
    const active = ok<PromotionBody>(await activate(made.id));
    expect(active.status).toBe('active');
    expect(active.live_status).toBe('live');
    expect(await eventsFor('promotion.activated', made.id)).toHaveLength(1);
    expect(await eventsFor('promotion.started', made.id)).toHaveLength(1);
    expect(ok<PromotionBody>(await post(`/promotion/${made.id}/pause`)).status).toBe('paused');
    expect(await eventsFor('promotion.paused', made.id)).toHaveLength(1);
    expect(ok<PromotionBody>(await post(`/promotion/${made.id}/resume`)).status).toBe('active');
    expect(await eventsFor('promotion.resumed', made.id)).toHaveLength(1);
    const ended = ok<PromotionBody>(await post(`/promotion/${made.id}/end`));
    expect(ended.status).toBe('ended');
    expect(ended.end_reason).toBe('manual');
    expect(await eventsFor('promotion.ended', made.id)).toHaveLength(1);
    expect(ok<PromotionBody>(await post(`/promotion/${made.id}/archive`)).status).toBe('archived');
    expect(await eventsFor('promotion.archived', made.id)).toHaveLength(1);
    const edit = await patch(`/promotion/${made.id}`, { name: uniqueName('after archive') });
    expect(edit.status).toBe(409);
  });

  it('rejects transitions the state machine does not allow', async () => {
    const made = await promotion();
    const resumed = await post(`/promotion/${made.id}/resume`);
    expect(resumed.status).toBe(409);
    expect(errorOf(resumed)?.code).toBe('STATE_TRANSITION');
    expect((await post(`/promotion/${made.id}/pause`)).status).toBe(409);
    ok(await activate(made.id));
    expect((await activate(made.id)).status).toBe(409);
  });

  it('schedules a future start, unschedules back to draft, and the scheduler starts it (AC-F13-03)', async () => {
    const made = await promotion({ starts_at: future(60) });
    const scheduled = ok<PromotionBody>(await activate(made.id));
    expect(scheduled.status).toBe('scheduled');
    expect(scheduled.live_status).toBe('not_started');
    expect(await eventsFor('promotion.started', made.id)).toHaveLength(0);
    expect(ok<PromotionBody>(await post(`/promotion/${made.id}/unschedule`)).status).toBe('draft');
    ok(await activate(made.id));
    await app.inEnvironment(() =>
      db
        .update(schema.promotion)
        .set({ starts_at: new Date(Date.now() - 5_000) })
        .where(eq(schema.promotion.id, decodeId(made.id))),
    );
    await promotionScheduler().tick();
    const started = await readPromotion(made.id);
    expect(started.status).toBe('active');
    expect(started.live_status).toBe('live');
    expect(await eventsFor('promotion.started', made.id)).toHaveLength(1);
    await promotionScheduler().tick();
    expect(await eventsFor('promotion.started', made.id)).toHaveLength(1);
  });

  it('ends an active promotion when its window closes (reason schedule)', async () => {
    const made = await promotion({ ends_at: future(60) });
    ok(await activate(made.id));
    await app.inEnvironment(() =>
      db
        .update(schema.promotion)
        .set({ ends_at: new Date(Date.now() - 5_000) })
        .where(eq(schema.promotion.id, decodeId(made.id))),
    );
    await promotionScheduler().tick();
    const ended = await readPromotion(made.id);
    expect(ended.status).toBe('ended');
    expect(ended.end_reason).toBe('schedule');
    expect(await eventsFor('promotion.ended', made.id)).toHaveLength(1);
  });

  it('creates and activates in one call with discounts:publish', async () => {
    const made = ok<PromotionBody>(
      await post('/promotion', {
        name: uniqueName('Instant'),
        type: 'catalogue',
        rules: [percentRule(pl.id)],
        activate: true,
      }),
      201,
    );
    expect(made.status).toBe('active');
  });
});

describe('promotion delete, duplicate, bulk and translate', () => {
  it('deletes a draft, and an unknown id is a 404', async () => {
    const made = await promotion();
    ok(await del(`/promotion/${made.id}`));
    expect((await get(`/promotion/${made.id}`)).status).toBe(404);
    expect(await eventsFor('promotion.deleted', made.id)).toHaveLength(1);
    expect((await del(`/promotion/${made.id}`)).status).toBe(404);
  });

  it('needs discounts:delete', async () => {
    const made = await promotion();
    expect((await del(`/promotion/${made.id}`, {}, writer)).status).toBe(403);
  });

  it('duplicates as a draft copy with new rule ids', async () => {
    const made = await promotion();
    ok(await activate(made.id));
    const copy = ok<PromotionBody>(await post(`/promotion/${made.id}/duplicate`, {}));
    expect(copy.id).not.toBe(made.id);
    expect(copy.status).toBe('draft');
    expect(copy.name).not.toBe(made.name);
    expect(copy.rules).toHaveLength(1);
    expect(copy.rules[0]?.id).not.toBe(made.rules[0]?.id);
  });

  it('runs bulk operations with one result per id', async () => {
    const [a, b] = [await promotion(), await promotion()];
    ok(await activate(a.id));
    const paused = ok<{ results: { id: string; ok: boolean; error?: { code: string } }[] }>(
      await post('/promotion/bulk-pause', { ids: [a.id, b.id, 'prm_unknownunknownunknown00'] }),
    );
    expect(paused.results).toHaveLength(3);
    expect(paused.results[0]?.ok).toBe(true);
    expect(paused.results[1]?.ok).toBe(false);
    expect(paused.results[2]?.ok).toBe(false);
    const archived = ok<{ results: { ok: boolean }[] }>(
      await post('/promotion/bulk-archive', { ids: [a.id] }),
    );
    expect(archived.results[0]?.ok).toBe(true);
    const deleted = ok<{ results: { ok: boolean }[] }>(
      await post('/promotion/bulk-delete', { ids: [b.id] }),
    );
    expect(deleted.results[0]?.ok).toBe(true);
  });

  it('stores a translation and returns it with the promotion', async () => {
    const made = await promotion();
    ok(
      await post(`/promotion/${made.id}/translate`, {
        locale: 'bs',
        name: 'Popust',
        storefront_label: 'Akcija',
      }),
    );
    const read = await readPromotion(made.id);
    expect(read.translations.find((entry) => entry.locale === 'bs')?.name).toBe('Popust');
  });
});

describe('predicate validation over the API (F13.2)', () => {
  it('validates a predicate and reports a missing currency as a warning', async () => {
    const valid = ok<{ valid: boolean; errors: unknown[]; warnings: { code: string }[] }>(
      await post('/promotion/validate-predicate', {
        kind: 'order',
        predicate: { field: 'subtotal', op: 'gte', value: { by_currency: { PLN: '200.00' } } },
        channel_ids: [pl.id, de.id],
      }),
    );
    expect(valid.valid).toBe(true);
    expect(valid.warnings.some((warning) => warning.code === 'PREDICATE_CURRENCY_MISSING')).toBe(
      true,
    );
    const invalid = ok<{ valid: boolean; errors: { reason: string }[] }>(
      await post('/promotion/validate-predicate', {
        kind: 'order',
        predicate: { field: 'subtotal', op: 'in', value: [1] },
      }),
    );
    expect(invalid.valid).toBe(false);
    expect(invalid.errors.length).toBeGreaterThan(0);
  });

  it('refuses an invalid predicate when saving a promotion rule', async () => {
    const result = await post('/promotion', {
      name: uniqueName('BadPredicate'),
      type: 'order',
      rules: [
        {
          reward_type: 'subtotal_discount',
          reward_value_type: 'percentage',
          reward_value: 5,
          order_predicate: { field: 'nonsense', op: 'eq', value: 1 },
          channels: [{ channel_id: pl.id }],
        },
      ],
    });
    expect(result.status).toBe(422);
  });

  it('is readable with discounts:read only', async () => {
    expect(
      (
        await post(
          '/promotion/validate-predicate',
          { kind: 'order', predicate: { field: 'first_order', op: 'eq', value: true } },
          reader,
        )
      ).status,
    ).toBe(200);
  });
});

describe('permissions', () => {
  it('lets a reader read but not write', async () => {
    const made = await promotion();
    expect((await get(`/promotion/${made.id}`, reader)).status).toBe(200);
    expect((await get('/promotion', reader)).status).toBe(200);
    expect(
      (await post('/promotion', { name: uniqueName('Nope'), type: 'catalogue' }, reader)).status,
    ).toBe(403);
    expect((await patch(`/promotion/${made.id}`, { priority: 1 }, reader)).status).toBe(403);
  });
});

function decodeId(publicId: string): string {
  const decoded = decodePublicId('prm', publicId);
  if (decoded === undefined) throw new Error('not a promotion id');
  return decoded;
}
