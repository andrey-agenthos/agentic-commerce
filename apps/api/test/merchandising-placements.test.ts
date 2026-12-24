import { decodePublicId, PlacementExperimentSchema } from '@commerce/contracts';
import { db, newId, runInScope, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateToken } from '../src/api-keys/token.js';
import {
  assignVariant,
  bucketOf,
  murmur3_32,
  subjectOf,
  variantForBucket,
} from '../src/merchandising/placement-assign.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.8 placements admin and A/B: placement CRUD with translations, validation of strategy,
 * filters and experiments, the experiment lifecycle (§7.4), deterministic assignment (AC-F11-14)
 * and the read path answering with the assigned variant.
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let pk: string;
let channel: { uuid: string; id: string };
type Product = { id: string; variants: { id: string }[] };
let suit: Product;
let ties: Product[];
let tieCategory: { id: string };

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const patch = (url: string, body: Json = {}, key = admin) => app.call(key, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
const del = (url: string, key = admin) => app.call(key, 'DELETE', url);
const store = (url: string) => app.call(pk, 'GET', url, undefined, 'storefront');
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const failure = (result: { status: number; body: Json }) =>
  (result.body as { errors: { code: string; field?: string }[] }).errors[0];
const raw = (prefix: string, id: string) => decodePublicId(prefix, id) as string;

type Placement = {
  id: string;
  key: string;
  name: string;
  title: string | null;
  status: string;
  context_type: string;
  relation_types: string[];
  strategy: { mode: string; steps: { source: string; weight?: number }[] };
  filters: { exclude_selector: Json | null };
  min_items: number;
  max_items: number;
  experiment: {
    status: string;
    assignment: string;
    winner: string | null;
    started_at: string | null;
    variants: { key: string; weight: number; strategy: Json | null; max_items: number | null }[];
  } | null;
  translations: { locale: string; title: string | null; is_outdated: boolean }[];
  built_in: boolean;
  version: number;
};
type Recommendations = {
  ab_variant: string | null;
  items: { product: { id: string } }[];
  empty_reason: string | null;
};

const MANUAL_ONLY = { steps: [{ source: 'manual' }] };
const RULES_ONLY = { steps: [{ source: 'rules' }] };
const EXPERIMENT = {
  assignment: 'visitor',
  primary_metric: 'attach_rate',
  variants: [
    { key: 'A', label: 'Manual first', weight: 50, strategy: MANUAL_ONLY },
    { key: 'B', label: 'Rules only', weight: 50, strategy: RULES_ONLY },
  ],
};
const NO_CAPS = { max_per_category: null, max_per_brand: null };

const body = (key: string, extra: Json = {}): Json => ({
  key,
  name: `Placement ${key}`,
  surface: 'pdp',
  relation_types: ['complementary'],
  strategy: { steps: [{ source: 'manual' }, { source: 'rules' }] },
  // No warehouse in this app: stock is not what these tests are about.
  filters: { in_stock: 'ignore' },
  diversity: NO_CAPS,
  ...extra,
});

const recommend = (key: string, visitor?: string) =>
  store(
    `/recommendations?placement=${key}&channel=${channel.id}&context=${encodeURIComponent(JSON.stringify({ product_id: suit.id }))}${visitor === undefined ? '' : `&visitor_id=${visitor}`}`,
  );
const ids = (answer: { items: { product: { id: string } }[] }) =>
  answer.items.map((item) => item.product.id).sort();

async function edge(target: Product, origin: 'manual' | 'rule') {
  await app.inEnvironment(() =>
    db.insert(schema.productRelation).values({
      id: newId(),
      environment_id: app.env.id,
      source_product_id: raw('prd', suit.id),
      target_product_id: raw('prd', target.id),
      relation_type: 'complementary',
      origin,
      origin_detail: origin,
      status: 'active',
      score: '0.5',
      origin_scores: origin === 'rule' ? { rule: 0.5 } : {},
    }),
  );
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-placements' });
  channel = await app.seedChannel('BA', 'BAM');
  await app.inEnvironment(() =>
    db
      .update(schema.channel)
      .set({ status: 'active' })
      .where(sql`${schema.channel.id} = ${channel.uuid}`),
  );
  admin = await app.seedKey([
    'merchandising:read',
    'merchandising:write',
    'merchandising:delete',
    'channels:read',
    'categories:read',
    'categories:write',
    'products:read',
    'products:write',
    'products:publish',
    'product_types:read',
    'product_types:write',
  ]);
  reader = await app.seedKey(['merchandising:read']);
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
  const type = ok<{ id: string }>(
    await post('/product-type', { name: uniqueName('Wear'), has_variants: false }),
    201,
  );
  const category = async (name: string) =>
    ok<{ id: string }>(await post('/category', { name: uniqueName(name), is_visible: true }), 201);
  const suits = await category('Suits');
  tieCategory = await category('Ties');
  const make = async (name: string, primary: string) =>
    ok<Product>(
      await post('/product', {
        product_type: type.id,
        name: uniqueName(name),
        status: 'active',
        primary_category: primary,
        channel_listings: [
          {
            channel: channel.id,
            is_published: true,
            published_at: new Date(Date.now() - 300_000).toISOString(),
            available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
          },
        ],
        variants: [
          {
            sku: `${name.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${String(Math.random()).slice(2, 8)}`,
            channel_listings: [{ channel: channel.id, price: '50.00' }],
          },
        ],
      }),
      201,
    );
  suit = await make('Suit', suits.id);
  ties = [];
  for (const n of [1, 2, 3, 4]) ties.push(await make(`Tie ${String(n)}`, tieCategory.id));
  const [t1, t2, t3, t4] = ties as [Product, Product, Product, Product];
  await edge(t1, 'manual');
  await edge(t2, 'manual');
  await edge(t3, 'rule');
  await edge(t4, 'rule');
}, 300_000);

afterAll(() => app.stop());

describe('assignment (§5.10.3, AC-F11-14)', () => {
  it('is MurmurHash3 x86 32-bit', () => {
    expect(murmur3_32('')).toBe(0);
    expect(murmur3_32('hello')).toBe(0x248bfa47);
    expect(murmur3_32('The quick brown fox jumps over the lazy dog')).toBe(0x2e4ff723);
  });

  it('picks the first variant whose cumulative weight × 100 exceeds the bucket', () => {
    const variants = [
      { key: 'A', weight: 20 },
      { key: 'B', weight: 30 },
      { key: 'C', weight: 50 },
    ];
    expect(variantForBucket(variants, 0)?.key).toBe('A');
    expect(variantForBucket(variants, 1999)?.key).toBe('A');
    expect(variantForBucket(variants, 2000)?.key).toBe('B');
    expect(variantForBucket(variants, 4999)?.key).toBe('B');
    expect(variantForBucket(variants, 9999)?.key).toBe('C');
  });

  it('gives the same visitor the same variant and splits 10 000 visitors 50 % ± 2 %', () => {
    const experiment = PlacementExperimentSchema.parse({ ...EXPERIMENT, status: 'running' });
    const placementId = newId();
    let a = 0;
    for (let n = 0; n < 10_000; n += 1) {
      const subjects = { visitorId: `visitor-${String(n)}` };
      const first = assignVariant(placementId, experiment, subjects);
      expect(assignVariant(placementId, experiment, subjects)?.key).toBe(first?.key);
      if (first?.key === 'A') a += 1;
    }
    expect(a / 10_000).toBeGreaterThanOrEqual(0.48);
    expect(a / 10_000).toBeLessThanOrEqual(0.52);
    expect(bucketOf(placementId, 'visitor-1')).toBe(bucketOf(placementId, 'visitor-1'));
  });

  it('follows the subject the experiment names and assigns nothing without one', () => {
    const both = { visitorId: 'v1', customerId: 'c1', sessionId: 's1' };
    expect(subjectOf('visitor', both)).toBe('v1');
    expect(subjectOf('customer', both)).toBe('c1');
    expect(subjectOf('session', both)).toBe('s1');
    expect(subjectOf('customer', { visitorId: 'v1' })).toBe('v1');
    const running = PlacementExperimentSchema.parse({ ...EXPERIMENT, status: 'running' });
    expect(assignVariant(newId(), running, {})).toBeUndefined();
    const draft = PlacementExperimentSchema.parse(EXPERIMENT);
    expect(assignVariant(newId(), draft, { visitorId: 'v1' })).toBeUndefined();
  });
});

describe('placement CRUD (§9.1.4)', () => {
  it('creates, reads, lists, updates translations and deletes, with events and audit', async () => {
    const created = ok<Placement>(
      await post(
        '/placement',
        body('pdp_crud', {
          title: 'Complete the look',
          translations: [{ locale: 'bs', title: 'Upotpuni izgled' }],
        }),
      ),
      201,
    );
    expect(created.id).toMatch(/^rcp_/);
    expect(created.context_type).toBe('product');
    expect(created.built_in).toBe(false);
    expect(created.translations).toEqual([
      expect.objectContaining({ locale: 'bs', title: 'Upotpuni izgled', is_outdated: false }),
    ]);
    expect(ok<Placement>(await get(`/placement/${created.id}`, reader)).key).toBe('pdp_crud');
    const listed = ok<{ items: Placement[] }>(
      await get(
        '/placement?filter=' + encodeURIComponent(JSON.stringify({ key: { eq: 'pdp_crud' } })),
      ),
    );
    expect(listed.items.map((item) => item.key)).toEqual(['pdp_crud']);

    expect(failure(await post('/placement', body('pdp_crud')))).toMatchObject({
      code: 'UNIQUE',
      field: 'key',
    });

    const renamed = ok<Placement>(
      await patch(`/placement/${created.id}`, {
        expected_version: created.version,
        title: 'Finish the outfit',
      }),
    );
    expect(renamed.title).toBe('Finish the outfit');
    expect(renamed.translations[0]?.is_outdated).toBe(true);
    const retranslated = ok<Placement>(
      await patch(`/placement/${created.id}`, {
        translations: [{ locale: 'hr', title: 'Dovrši izgled' }],
      }),
    );
    expect(retranslated.translations.map((entry) => [entry.locale, entry.is_outdated])).toEqual([
      ['hr', false],
    ]);
    // The read path shows the translated title for the channel locale or falls back.
    const answer = ok<Recommendations & { placement: { title: string | null } }>(
      await recommend('pdp_crud'),
    );
    expect(answer.placement.title).toBe('Finish the outfit');

    expect((await patch(`/placement/${created.id}`, { name: 'Nope' }, reader)).status).toBe(403);
    expect(ok<{ deleted: boolean }>(await del(`/placement/${created.id}`)).deleted).toBe(true);
    expect((await get(`/placement/${created.id}`)).status).toBe(404);
    expect(failure(await recommend('pdp_crud'))?.code).toBe('PLACEMENT_NOT_FOUND');

    expect(await app.eventsOf('merchandising.placement.created')).not.toHaveLength(0);
    const updates = await app.eventsOf('merchandising.placement.updated');
    expect(
      updates.some((event) =>
        (event.data as { changed_fields: string[] }).changed_fields.includes('translations'),
      ),
    ).toBe(true);
    expect(await app.eventsOf('merchandising.placement.deleted')).toHaveLength(1);
    const audits = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} like 'placement.%'`),
    );
    expect(new Set(audits.map((entry) => entry.operation))).toEqual(
      new Set(['placement.create', 'placement.update', 'placement.delete']),
    );
  });

  it('starts a built-in key from its default and restores the default on delete', async () => {
    const created = ok<Placement>(
      await post('/placement', { key: 'cart_fbt', name: 'Cart FBT', surface: 'cart' }),
      201,
    );
    expect(created.built_in).toBe(true);
    expect(created.context_type).toBe('cart');
    expect(created.relation_types).toEqual([
      'frequently_bought_together',
      'complementary',
      'accessory',
      'spare_part',
    ]);
    expect(created.strategy.steps.map((step) => step.source)).toEqual([
      'copurchase',
      'manual',
      'rules',
      'ai_complements',
    ]);
    expect(created.max_items).toBe(8);
    ok(await del(`/placement/${created.id}`));
  });

  it('pauses a placement on the storefront', async () => {
    const created = ok<Placement>(await post('/placement', body('pdp_pause')), 201);
    expect(ok<Recommendations>(await recommend('pdp_pause')).items).toHaveLength(4);
    ok(await patch(`/placement/${created.id}`, { status: 'paused' }));
    const paused = ok<Recommendations>(await recommend('pdp_pause'));
    expect(paused.items).toEqual([]);
    expect(paused.empty_reason).toBe('paused');
  });

  it('validates context type, step relation types, limits, selectors and experiments', async () => {
    expect(
      failure(await post('/placement', body('bad_ctx', { context_type: 'cart' }))),
    ).toMatchObject({ code: 'INVALID', field: 'context_type' });
    expect(
      failure(
        await post(
          '/placement',
          body('bad_steps', {
            strategy: { steps: [{ source: 'manual', relation_types: ['alternative'] }] },
          }),
        ),
      ),
    ).toMatchObject({ code: 'INVALID', field: 'strategy.steps[0].relation_types' });
    expect(
      failure(await post('/placement', body('bad_limits', { min_items: 6, max_items: 3 }))),
    ).toMatchObject({ code: 'INVALID', field: 'min_items' });
    expect(
      failure(
        await post('/placement', body('bad_source', { strategy: { steps: [{ source: 'nope' }] } })),
      )?.field,
    ).toMatch(/^strategy\.steps\[0\]\.source/);
    expect(
      failure(
        await post(
          '/placement',
          body('bad_selector', { filters: { exclude_selector: { field: 'nope', op: 'in' } } }),
        ),
      )?.code,
    ).toBe('INVALID');
    const weights = failure(
      await post(
        '/placement',
        body('bad_weights', {
          experiment: {
            variants: [
              { key: 'A', weight: 60 },
              { key: 'B', weight: 30 },
            ],
          },
        }),
      ),
    );
    expect(weights).toMatchObject({ code: 'INVALID' });
    expect(weights?.field).toMatch(/^experiment\.variants/);
    const duplicate = failure(
      await post(
        '/placement',
        body('bad_keys', {
          experiment: {
            variants: [
              { key: 'A', weight: 50 },
              { key: 'A', weight: 50 },
            ],
          },
        }),
      ),
    );
    expect(duplicate?.field).toBe('experiment.variants[1].key');
  });

  it('applies the exclude selector in the read path (F13 catalogue predicate)', async () => {
    ok(
      await post(
        '/placement',
        body('pdp_selector', {
          filters: {
            in_stock: 'ignore',
            exclude_selector: { field: 'category', op: 'in_tree', value: [tieCategory.id] },
          },
        }),
      ),
      201,
    );
    const answer = ok<Recommendations>(await recommend('pdp_selector'));
    expect(answer.items).toEqual([]);
    const preview = ok<{ filtered_out: { reason: string }[] }>(
      await post('/placement/preview', {
        placement: 'pdp_selector',
        channel_id: channel.id,
        context: { product_id: suit.id },
      }),
    );
    expect(preview.filtered_out.map((entry) => entry.reason)).toEqual(
      Array.from({ length: 4 }, () => 'selector'),
    );
  });
});

describe('experiments (§7.4) and the read path', () => {
  it('runs draft → running → stopped → promoted, refusing variant changes while running (E21)', async () => {
    const created = ok<Placement>(
      await post('/placement', body('pdp_lifecycle', { experiment: EXPERIMENT })),
      201,
    );
    expect(created.experiment?.status).toBe('draft');
    expect(failure(await post(`/placement/${created.id}/experiment-stop`))?.code).toBe(
      'STATE_TRANSITION',
    );
    const started = ok<Placement>(await post(`/placement/${created.id}/experiment-start`));
    expect(started.experiment?.status).toBe('running');
    expect(started.experiment?.started_at).not.toBeNull();
    expect(failure(await post(`/placement/${created.id}/experiment-start`))?.code).toBe(
      'STATE_TRANSITION',
    );
    const reweighted = {
      ...EXPERIMENT,
      variants: [
        { ...EXPERIMENT.variants[0], weight: 70 },
        { ...EXPERIMENT.variants[1], weight: 30 },
      ],
    };
    expect(failure(await patch(`/placement/${created.id}`, { experiment: reweighted }))?.code).toBe(
      'STATE_TRANSITION',
    );
    expect(failure(await patch(`/placement/${created.id}`, { experiment: null }))?.code).toBe(
      'STATE_TRANSITION',
    );
    // Other fields, and the same experiment sent back, keep it running.
    const renamed = ok<Placement>(
      await patch(`/placement/${created.id}`, { name: 'Renamed', experiment: EXPERIMENT }),
    );
    expect(renamed.experiment?.status).toBe('running');
    expect(
      failure(await post(`/placement/${created.id}/experiment-stop`, { winner: 'Z' }))?.field,
    ).toBe('winner');
    const stopped = ok<Placement>(
      await post(`/placement/${created.id}/experiment-stop`, { winner: 'B' }),
    );
    expect(stopped.experiment).toMatchObject({ status: 'stopped', winner: 'B' });
    const promoted = ok<Placement>(
      await post(`/placement/${created.id}/experiment-promote-winner`),
    );
    expect(promoted.experiment).toBeNull();
    expect(promoted.strategy.steps.map((step) => step.source)).toEqual(['rules']);
    const events = await app.eventsOf('merchandising.placement.updated');
    expect(
      events.filter((event) => (event.data as { key: string }).key === 'pdp_lifecycle').length,
    ).toBeGreaterThanOrEqual(4);
  });

  it('answers each visitor with their assigned variant, always the same (AC-F11-14)', async () => {
    const created = ok<Placement>(
      await post('/placement', body('pdp_ab', { experiment: EXPERIMENT })),
      201,
    );
    ok(await post(`/placement/${created.id}/experiment-start`));
    const experiment = PlacementExperimentSchema.parse({ ...EXPERIMENT, status: 'running' });
    const placementId = raw('rcp', created.id);
    const [t1, t2, t3, t4] = ties as [Product, Product, Product, Product];
    const manual = [t1.id, t2.id].sort();
    const rules = [t3.id, t4.id].sort();
    const seen = new Set<string>();
    for (let n = 0; n < 12; n += 1) {
      const visitor = `visitor-${String(n)}`;
      const expected = assignVariant(placementId, experiment, { visitorId: visitor })?.key;
      const first = ok<Recommendations>(await recommend('pdp_ab', visitor));
      const again = ok<Recommendations>(await recommend('pdp_ab', visitor));
      expect(first.ab_variant).toBe(expected);
      expect(again.ab_variant).toBe(expected);
      expect(ids(first)).toEqual(expected === 'A' ? manual : rules);
      expect(ids(again)).toEqual(ids(first));
      seen.add(first.ab_variant ?? '');
    }
    expect(seen).toEqual(new Set(['A', 'B']));
    // Without a subject the shopper gets the placement itself.
    const anonymous = ok<Recommendations>(await recommend('pdp_ab'));
    expect(anonymous.ab_variant).toBeNull();
    expect(ids(anonymous)).toEqual([...manual, ...rules].sort());
    // `placement.preview` runs a chosen variant.
    const preview = ok<Recommendations>(
      await post('/placement/preview', {
        placement: 'pdp_ab',
        channel_id: channel.id,
        context: { product_id: suit.id },
        ab_variant: 'B',
      }),
    );
    expect(preview.ab_variant).toBe('B');
    expect(ids(preview)).toEqual(rules);
    expect(
      failure(
        await post('/placement/preview', {
          placement: 'pdp_ab',
          channel_id: channel.id,
          context: { product_id: suit.id },
          ab_variant: 'Q',
        }),
      )?.field,
    ).toBe('ab_variant');
  });
});
