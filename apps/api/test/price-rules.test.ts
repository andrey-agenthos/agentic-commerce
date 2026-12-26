import { decodePublicId } from '@commerce/contracts';
import { db, newId, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolvePriceListDependencies, type ExchangeRateLookup } from '../src/price-lists/ports.js';
import { priceRulesTick } from '../src/price-lists/rule-signals.js';
import {
  errorOf,
  startCatalogApp,
  uniqueName,
  type CatalogApp,
  type Json,
} from './support/catalog-app.js';

/**
 * F12.10 channel price rules (F12 §8.7, §9.6): runs write the target channel through F07, dry runs
 * keep a diff and write nothing (AC-F12-26), manual edits lock (AC-F12-24), the FX guard pauses
 * (AC-F12-25). AC-F12-22 and AC-F12-23 are also covered end to end; the arithmetic is in
 * price-rules-engine.test.ts.
 */

class SettableRates implements ExchangeRateLookup {
  value = '0.2326';
  rate() {
    return Promise.resolve({ rate: this.value, effective_from: new Date('2026-12-01T00:00:00Z') });
  }
}

type Made = { id: string; variants: { id: string }[] };
type Rule = { id: string; status: string; paused_reason: string | null; last_rate: string | null };
type Run = {
  id: string;
  status: string;
  dry_run: boolean;
  has_diff: boolean;
  counts: Record<string, number>;
};

const rates = new SettableRates();
let app: CatalogApp;
let admin: string;
let productType: string;
let category: string;
let sequence = 0;
const channels: Record<'pl' | 'eu' | 'us', { uuid: string; id: string }> = {} as never;

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const post = (url: string, body: Json = {}) => app.call(admin, 'POST', url, body);
const get = (url: string) => app.call(admin, 'GET', url);

/** A product priced 100.00 PLN (cost 40.00) in PL and 10.00 EUR in EU. */
async function product(
  pl = '100.00',
  eu: string | null = '10.00',
  cost = '40.00',
): Promise<string> {
  const listing = (channel: string) => ({ channel });
  const made = ok<Made>(
    await post('/product', {
      product_type: productType,
      name: uniqueName('Item'),
      status: 'active',
      primary_category: category,
      channel_listings: [listing(channels.pl.id), listing(channels.eu.id)],
      variants: [
        {
          sku: `CPR-${String((sequence += 1))}-${String(Date.now())}`,
          channel_listings: [
            { channel: channels.pl.id, price: pl, cost },
            ...(eu === null ? [] : [{ channel: channels.eu.id, price: eu }]),
          ],
        },
      ],
    }),
    201,
  );
  return made.variants[0]?.id as string;
}

async function euListing(variant: string) {
  const id = decodePublicId('var', variant) as string;
  return app.inEnvironment(async () => {
    const rows = await db.execute<{ price: string | null; cost: string | null }>(sql`
      select price_amount::text as price, cost_amount::text as cost from variant_channel_listing
      where variant_id = ${id}::uuid and channel_id = ${channels.eu.uuid}::uuid`);
    return rows.rows[0];
  });
}

async function rule(extra: Json = {}): Promise<Rule> {
  return ok<Rule>(
    await post('/channel-price-rule', {
      source_channel_id: channels.pl.id,
      target_channel_id: channels.eu.id,
      rate_source: 'exchange_rate',
      markup_percent: '5',
      rounding: 'up_to_99',
      convert_cost: false,
      scope: { all: false, variant_ids: [] },
      ...extra,
    }),
    201,
  );
}

async function removeRule(id: string) {
  await post(`/channel-price-rule/${id}/deactivate`);
  ok(await app.call(admin, 'DELETE', `/channel-price-rule/${id}?delete_locks=true`));
}

const tick = () => priceRulesTick(resolvePriceListDependencies({ rates })).tick();

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'price-rules', priceLists: { rates } });
  channels.pl = await app.seedChannel('PL', 'PLN');
  channels.eu = await app.seedChannel('EU', 'EUR');
  channels.us = await app.seedChannel('US', 'USD');
  admin = await app.seedKey([
    'products:read',
    'products:write',
    'products:publish',
    'products:read_cost',
    'product_types:read',
    'product_types:write',
    'categories:read',
    'categories:write',
    'price_lists:read',
    'price_lists:write',
  ]);
  productType = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Type'), has_variants: true }),
    201,
  ).id;
  category = ok<{ id: string }>(await post('/category', { name: uniqueName('Shop') }), 201).id;
}, 180_000);
afterAll(() => app.stop());

describe('channel_price_rule runs', () => {
  it('AC-F12-22: converts 100.00 PLN at 0.2326 with 5 % markup to 24.99 EUR', async () => {
    const variant = await product();
    const made = await rule({ scope: { all: false, variant_ids: [variant] } });
    const activated = ok<{ rule: Rule; run: Run }>(
      await post(`/channel-price-rule/${made.id}/activate`),
    );
    expect(activated.rule.status).toBe('active');
    expect(activated.run.counts).toMatchObject({ evaluated: 1, updated: 1 });
    expect((await euListing(variant))?.price).toBe('24.9900');
    const history = await app.eventsOf('variant.price_changed');
    expect(
      history.some(
        (row) =>
          (row.data as Json)['variant_id'] === variant &&
          (row.data as Json)['cause'] === 'price_rule',
      ),
    ).toBe(true);
    await removeRule(made.id);
  });

  it('AC-F12-23: raises to the 30 % margin floor over the converted cost (28.99)', async () => {
    // Source cost 85.98 PLN × 0.2326 = 20.00 EUR.
    const variant = await product('100.00', '10.00', '85.98');
    const made = await rule({
      scope: { all: false, variant_ids: [variant] },
      convert_cost: true,
      min_margin_percent: '30',
    });
    const run = ok<{ run: Run }>(await post(`/channel-price-rule/${made.id}/activate`)).run;
    expect(run.counts).toMatchObject({ raised_to_margin: 1, updated: 1 });
    expect(await euListing(variant)).toEqual({ price: '28.9900', cost: '20.0000' });
    await removeRule(made.id);
  });

  it('AC-F12-26: a dry run changes no listing and keeps a CSV diff', async () => {
    const variant = await product();
    const made = await rule({ scope: { all: false, variant_ids: [variant] } });
    const run = ok<Run>(await post(`/channel-price-rule/${made.id}/run`, { dry_run: true }));
    expect(run).toMatchObject({ dry_run: true, has_diff: true, status: 'completed' });
    expect(run.counts).toMatchObject({ evaluated: 1, updated: 1 });
    expect((await euListing(variant))?.price).toBe('10.0000');
    const diff = ok<{ content_type: string; content: string }>(
      await get(`/channel-price-rule-run/${run.id}/diff`),
    );
    expect(diff.content_type).toBe('text/csv');
    const [header, line] = diff.content.trim().split('\n');
    expect(header).toContain('new_price');
    expect(line).toContain(variant);
    expect(line).toContain('24.99');
    const rules = ok<{ items: Rule[] }>(await get('/channel-price-rule'));
    expect(rules.items.find((r) => r.id === made.id)?.status).toBe('draft');
    ok(await app.call(admin, 'DELETE', `/channel-price-rule/${made.id}`));
  });

  it('AC-F12-24: a manual edit of the target price locks the variant; the next run skips it', async () => {
    const variant = await product();
    const made = await rule({ scope: { all: false, variant_ids: [variant] } });
    ok(await post(`/channel-price-rule/${made.id}/activate`));
    expect((await euListing(variant))?.price).toBe('24.9900');
    ok(
      await post('/variant-channel-listing/bulk-update', {
        items: [{ variant, channel: channels.eu.id, price: '22.00' }],
        source: 'manual',
      }),
    );
    // What the worker's consumer queues for each `variant.price_changed`.
    const changes = (await app.eventsOf('variant.price_changed'))
      .map((row) => row.data as Json)
      .filter((data) => data['variant_id'] === variant);
    await app.inEnvironment(async () => {
      for (const data of changes) {
        await db.execute(sql`
          insert into channel_price_rule_signal (id, kind, channel_id, variant_id, cause)
          values (${newId()}::uuid, 'price_changed', ${decodePublicId('chn', data['channel_id'] as string)}::uuid,
                  ${decodePublicId('var', variant)}::uuid, ${data['cause'] as string})`);
      }
    });
    await tick();
    const locks = ok<{ items: { variant_id: string; reason: string }[] }>(
      await get(`/channel-price-lock?channel_id=${channels.eu.id}`),
    );
    expect(locks.items).toContainEqual(
      expect.objectContaining({ variant_id: variant, reason: 'manual_edit' }),
    );
    const run = ok<Run>(await post(`/channel-price-rule/${made.id}/run`, {}));
    expect(run.counts).toMatchObject({ skipped_locked: 1, updated: 0 });
    expect((await euListing(variant))?.price).toBe('22.0000');
    ok(
      await post('/channel-price-lock/remove', {
        channel_id: channels.eu.id,
        variant_ids: [variant],
      }),
    );
    await removeRule(made.id);
  });

  it('AC-F12-25: a 12 % rate move against a 10 % guard pauses the rule and changes nothing', async () => {
    rates.value = '0.2326';
    const variant = await product();
    const made = await rule({ scope: { all: false, variant_ids: [variant] } });
    ok(await post(`/channel-price-rule/${made.id}/activate`));
    expect((await euListing(variant))?.price).toBe('24.9900');
    rates.value = '0.2605';
    await app.inEnvironment(() =>
      db.execute(sql`
        insert into channel_price_rule_signal (id, kind, base_currency, quote_currency)
        values (${newId()}::uuid, 'rate_updated', 'PLN', 'EUR')`),
    );
    await tick();
    const paused = ok<Rule>(await get(`/channel-price-rule/${made.id}`));
    expect(paused).toMatchObject({ status: 'paused', paused_reason: 'RATE_GUARD' });
    expect((await euListing(variant))?.price).toBe('24.9900');
    const refused = await post(`/channel-price-rule/${made.id}/resume`, {});
    expect(errorOf(refused)?.code).toBe('RATE_CONFIRMATION_REQUIRED');
    const resumed = ok<{ rule: Rule; run: Run }>(
      await post(`/channel-price-rule/${made.id}/resume`, { confirm_rate: true }),
    );
    expect(resumed.rule.status).toBe('active');
    expect(resumed.rule.last_rate).toBe('0.2605000000');
    // 100 × 0.2605 × 1.05 = 27.3525 → 27.99
    expect((await euListing(variant))?.price).toBe('27.9900');
    rates.value = '0.2326';
    await removeRule(made.id);
  });
});

describe('channel_price_rule constraints', () => {
  it('answers a step the status does not allow, and a stale version, with 409', async () => {
    const draft = await rule();
    for (const step of ['pause', 'resume']) {
      const refused = await post(`/channel-price-rule/${draft.id}/${step}`, {});
      expect(refused.status).toBe(409);
      expect(errorOf(refused)?.code).toBe('STATE_TRANSITION');
    }
    const stale = await app.call(admin, 'PATCH', `/channel-price-rule/${draft.id}`, {
      expected_version: 99,
    });
    expect(stale.status).toBe(409);
    expect(errorOf(stale)?.code).toBe('CONFLICT');
    await removeRule(draft.id);
  });

  it('refuses a second active rule for the target and a cycle', async () => {
    const first = await rule();
    ok(await post(`/channel-price-rule/${first.id}/activate`, { run_now: false }));
    const second = await rule({ source_channel_id: channels.us.id });
    expect(errorOf(await post(`/channel-price-rule/${second.id}/activate`))?.code).toBe(
      'PRICE_RULE_TARGET_TAKEN',
    );
    const back = await post('/channel-price-rule', {
      source_channel_id: channels.eu.id,
      target_channel_id: channels.pl.id,
    });
    expect(errorOf(back)?.code).toBe('PRICE_RULE_CYCLE');
    ok(await app.call(admin, 'DELETE', `/channel-price-rule/${second.id}`));
    await removeRule(first.id);
  });

  it('previews without writing', async () => {
    const variant = await product();
    const preview = ok<{ items: { variant_id: string; result: string; raw: string }[] }>(
      await post('/channel-price-rule/preview', {
        source_channel_id: channels.pl.id,
        target_channel_id: channels.eu.id,
        markup_percent: '5',
        variant_ids: [variant],
      }),
    );
    expect(preview.items[0]).toMatchObject({
      variant_id: variant,
      raw: '24.4230',
      result: '24.99',
    });
    expect((await euListing(variant))?.price).toBe('10.0000');
  });
});
