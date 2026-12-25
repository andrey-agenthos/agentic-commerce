import { decodePublicId } from '@commerce/contracts';
import { db, newId, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resolveMerchandisingDependencies } from '../src/merchandising/ports.js';
import { rank, type RuleSpec, type Unit } from '../src/merchandising/rule-engine.js';
import { drainEnvironment, queueProductChanges } from '../src/merchandising/rule-runs.js';
import { assertEdgeRoom } from '../src/merchandising/run-control.js';
import { startCatalogApp, uniqueName, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.4 relation rules: CRUD and validation (BR-F11-14/15), materialization (§8.3.2) with its
 * idempotency and edge ownership (BR-F11-12/13), preview, pause and the job queue
 * (AC-F11-04, AC-F11-05).
 */

let app: CatalogApp;
let admin: string;
let reader: string;
let channel: { uuid: string; id: string };
const deps = resolveMerchandisingDependencies();

type Product = { id: string; variants: { id: string }[] };
type Relation = {
  id: string;
  origin: string;
  origin_detail: string;
  status: string;
  reason_code: string | null;
  rule_id: string | null;
  sort_order: number | null;
  target_variant_id: string | null;
  target_product: { id: string };
  source_variant_id: string | null;
};
type Rule = {
  id: string;
  status: string;
  bidirectional: boolean;
  match_conditions: { kind: string; disabled?: boolean }[];
  warnings: string[];
  edge_count: number;
  last_run: { id: string; status: string } | null;
  version: number;
};
type Run = { id: string; status: string; stats: Record<string, number>; trigger: string };

const post = (url: string, body: Json = {}, key = admin) => app.call(key, 'POST', url, body);
const patch = (url: string, body: Json) => app.call(admin, 'PATCH', url, body);
const get = (url: string, key = admin) => app.call(key, 'GET', url);
const del = (url: string, body?: Json) => app.call(admin, 'DELETE', url, body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const code = (result: { status: number; body: Json }) =>
  (result.body as { errors?: { code: string; field?: string }[] }).errors?.[0];

const color: Record<string, string> = {};
const occasion: Record<string, string> = {};
let colorId: string;
let occasionId: string;
const category: Record<string, string> = {};
const byCategory = new Map<string, string>();
const ties: Product[] = [];
let blackBurgundyTie: Product;
let suitType: string;
let suitAttributes: (colorName: string) => Json[];

/** The edges of the job: runs queued runs of the test environment. */
const drain = () => drainEnvironment(deps, { id: app.env.id, organization_id: app.orgId });

const edgesOf = async (product: Product, type = 'complementary') =>
  ok<{ by_type: Record<string, Relation[]> }>(
    await get(`/product/${product.id}/relations?include_suggested=true&include_rejected=true`),
  ).by_type[type] ?? [];

/** The §8.3.1 "Suits complete-the-look" rule. */
const suitsRule = (extra: Json = {}): Json => ({
  name: uniqueName('Suits complete-the-look'),
  template_key: 'category_map',
  relation_type: 'complementary',
  source_selector: { field: 'category', op: 'in_tree', value: [category['suits']] },
  target_selector: {
    or: ['ties', 'shirts', 'belts', 'shoes'].map((key) => ({
      field: 'category',
      op: 'in_tree',
      value: [category[key]],
    })),
  },
  match_mode: 'weighted',
  min_match_score: 0.3,
  match_conditions: [
    { kind: 'not_same_leaf_category', required: true },
    {
      kind: 'attribute_compatible',
      source_attribute: 'color',
      target_attribute: 'color',
      map: {
        navy: ['navy', 'burgundy', 'silver', 'light-blue', 'white'],
        charcoal: ['black', 'burgundy', 'silver', 'white'],
      },
      required: false,
      weight: 0.5,
    },
    { kind: 'same_attribute_group_value', attribute: 'occasion', required: false, weight: 0.3 },
    { kind: 'price_ratio', min: 0.03, max: 0.6, required: true },
    { kind: 'same_brand', required: false, weight: 0.2 },
  ],
  ranking: {
    order_by: [
      { key: 'match_score', dir: 'desc' },
      { key: 'bestseller_rank_30d', dir: 'asc' },
    ],
  },
  max_targets_per_source: 12,
  max_targets_per_category: 3,
  apply_per_source_variant: true,
  target_variant_strategy: 'matching_attributes',
  variant_match_attributes: ['color'],
  bidirectional: true,
  output_status: 'active',
  reason_code: 'completes_the_look',
  ...extra,
});

async function makeProduct(input: {
  name: string;
  type: string;
  category: string;
  price: string;
  attributes?: Json[];
  variants?: Json[][];
}): Promise<Product> {
  const variants = (input.variants ?? [[]]).map((attributes, index) => ({
    sku: `${input.name.toUpperCase().replace(/[^A-Z0-9]+/g, '-')}-${String(index)}-${String(Math.random()).slice(2, 8)}`,
    ...(attributes.length > 0 ? { attributes } : {}),
    channel_listings: [{ channel: channel.id, price: input.price }],
  }));
  const product = ok<Product>(
    await post('/product', {
      product_type: input.type,
      name: uniqueName(input.name),
      status: 'active',
      primary_category: input.category,
      ...(input.attributes ? { attributes: input.attributes } : {}),
      channel_listings: [
        {
          channel: channel.id,
          is_published: true,
          published_at: new Date(Date.now() - 300_000).toISOString(),
          available_for_purchase_at: new Date(Date.now() - 60_000).toISOString(),
        },
      ],
      variants,
    }),
    201,
  );
  byCategory.set(product.id, input.category);
  return product;
}

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merchandising-rules' });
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
    'attributes:read',
    'attributes:write',
  ]);
  reader = await app.seedKey(['merchandising:read', 'products:read']);

  const attribute = async (slug: string, values: string[], out: Record<string, string>) => {
    const made = ok<{ id: string }>(
      await post('/attribute', { name: slug, slug, input_type: 'dropdown' }),
      201,
    );
    for (const value of values) {
      out[value] = ok<{ id: string }>(
        await post('/attribute-value', { attribute: made.id, name: value }),
        201,
      ).id;
    }
    return made.id;
  };
  colorId = await attribute(
    'color',
    ['navy', 'charcoal', 'burgundy', 'black', 'white', 'silver'],
    color,
  );
  occasionId = await attribute('occasion', ['wedding', 'casual'], occasion);
  const value = (attributeId: string, valueId: string | undefined) => ({
    attribute: attributeId,
    dropdown: { value: valueId },
  });
  suitAttributes = (colorName) => [
    value(colorId, color[colorName]),
    value(occasionId, occasion['wedding']),
  ];

  for (const key of ['suits', 'ties', 'shirts', 'belts', 'shoes']) {
    category[key] = ok<{ id: string }>(await post('/category', { name: uniqueName(key) }), 201).id;
  }
  suitType = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName('Suit'),
      has_variants: false,
      product_attributes: [{ attribute: colorId }, { attribute: occasionId }],
    }),
    201,
  ).id;
  const tieType = ok<{ id: string }>(
    await post('/product-type', {
      name: uniqueName('Tie'),
      has_variants: true,
      variant_attributes: [{ attribute: colorId, is_variant_selection: true }],
    }),
    201,
  ).id;
  for (let index = 0; index < 4; index += 1) {
    ties.push(
      await makeProduct({
        name: `Tie ${String(index)}`,
        type: tieType,
        category: category['ties'] as string,
        price: '50.00',
        variants: [
          [value(colorId, color['black'])],
          [value(colorId, color['navy'])],
          [value(colorId, color['burgundy'])],
        ],
      }),
    );
  }
  blackBurgundyTie = await makeProduct({
    name: 'Tie two-tone',
    type: tieType,
    category: category['ties'] as string,
    price: '45.00',
    variants: [[value(colorId, color['black'])], [value(colorId, color['burgundy'])]],
  });
  for (const [key, colorName, price] of [
    ['shirts', 'white', '80.00'],
    ['belts', 'black', '60.00'],
    ['shoes', 'black', '150.00'],
  ] as const) {
    for (let index = 0; index < 4; index += 1) {
      await makeProduct({
        name: `${key} ${String(index)}`,
        type: suitType,
        category: category[key] as string,
        price,
        attributes: suitAttributes(colorName),
      });
    }
  }
}, 300_000);

afterAll(() => app.stop());

describe('relation_rule validation (BR-F11-14/15)', () => {
  it('refuses mined types, bad selectors and too many conditions', async () => {
    expect(
      code(await post('/relation-rule', suitsRule({ relation_type: 'frequently_bought_together' })))
        ?.code,
    ).toBe('INVALID');
    const selector = code(
      await post('/relation-rule', suitsRule({ source_selector: { field: 'nope', op: 'in' } })),
    );
    expect(selector?.code).toBe('INVALID');
    expect(selector?.field).toBe('source_selector.field');
    const tooMany = await post(
      '/relation-rule',
      suitsRule({
        match_conditions: Array.from({ length: 11 }, () => ({ kind: 'same_brand' })),
      }),
    );
    expect(code(tooMany)?.field).toBe('match_conditions');
    expect([400, 422]).toContain(tooMany.status);
    expect(
      code(
        await post(
          '/relation-rule',
          suitsRule({
            target_variant_strategy: 'matching_attributes',
            variant_match_attributes: [],
          }),
        ),
      )?.field,
    ).toBe('variant_match_attributes');
    expect((await post('/relation-rule', suitsRule(), reader)).status).toBe(403);
  });

  it('forces alternatives bidirectional and guards complement rules against substitutes', async () => {
    const alternative = ok<Rule>(
      await post(
        '/relation-rule',
        suitsRule({ relation_type: 'alternative', bidirectional: false, match_conditions: [] }),
      ),
      201,
    );
    expect(alternative.bidirectional).toBe(true);
    expect(alternative.match_conditions).toEqual([]);
    const complement = ok<Rule>(
      await post('/relation-rule', suitsRule({ match_conditions: [] })),
      201,
    );
    expect(complement.match_conditions.map((entry) => entry.kind)).toEqual([
      'not_same_leaf_category',
    ]);
    expect(complement.warnings).toEqual([]);
    const allowed = ok<Rule>(
      await patch(`/relation-rule/${complement.id}`, {
        match_conditions: [{ kind: 'not_same_leaf_category', disabled: true }],
      }),
    );
    expect(allowed.warnings).toEqual(['same_leaf_category_allowed']);
    for (const rule of [alternative, complement]) {
      ok(await del(`/relation-rule/${rule.id}`));
    }
  });

  it('caps active rules at 200 (BR-F11-15)', async () => {
    const draft = ok<Rule>(await post('/relation-rule', suitsRule()), 201);
    const filler = Array.from({ length: 200 }, (_, index) => ({
      id: newId(),
      environment_id: app.env.id,
      name: `filler ${String(index)}`,
      status: 'active' as const,
      relation_type: 'complementary' as const,
      source_selector: { field: 'product', op: 'in', value: [newId()] },
      target_selector: { field: 'product', op: 'in', value: [newId()] },
    }));
    await app.inEnvironment(() => db.insert(schema.relationRule).values(filler));
    const refused = await post(`/relation-rule/${draft.id}/activate`);
    expect(code(refused)?.code).toBe('PLAN_LIMIT_EXCEEDED');
    await app.inEnvironment(() => db.delete(schema.relationRule).where(sql`name like 'filler %'`));
    ok(await del(`/relation-rule/${draft.id}`));
  });
});

describe('relation_rule materialization (§8.3.2)', () => {
  let rule: Rule;
  let suit: Product;

  it('AC-F11-04: a new navy suit gets ≤ 12 edges, ≤ 3 per category, matching tie variants', async () => {
    rule = ok<Rule>(await post('/relation-rule', suitsRule()), 201);
    const activated = ok<{ rule: Rule; run: Run }>(
      await post(`/relation-rule/${rule.id}/activate`),
    );
    expect(activated.rule.status).toBe('active');
    expect(activated.run.status).toBe('queued');
    // CONFLICT while a run of the rule is queued or running.
    expect(code(await post(`/relation-rule/${rule.id}/run`))?.code).toBe('CONFLICT');
    const [first] = await drain();
    expect(first?.status).toBe('completed');

    // The suit is published after the rule: its product change queues a run (the worker consumer).
    suit = await makeProduct({
      name: 'Navy suit',
      type: suitType,
      category: category['suits'] as string,
      price: '1000.00',
      attributes: suitAttributes('navy'),
    });
    const raw = decodePublicId('prd', suit.id) as string;
    expect(await app.inEnvironment(() => queueProductChanges([raw]))).toBeGreaterThan(0);
    const runs = await drain();
    expect(runs.map((run) => run.status)).toEqual(['completed']);
    expect(runs[0]?.trigger).toBe('product_change');

    const edges = (await edgesOf(suit)).filter((edge) => edge.origin === 'rule');
    expect(edges.length).toBe(12);
    const perCategory = new Map<string, number>();
    for (const edge of edges) {
      const key = byCategory.get(edge.target_product.id) ?? '';
      perCategory.set(key, (perCategory.get(key) ?? 0) + 1);
      expect(edge.reason_code).toBe('completes_the_look');
      expect(edge.rule_id).toBe(rule.id);
      expect(edge.source_variant_id).toBe(suit.variants[0]?.id);
    }
    expect([...perCategory.values()].every((count) => count <= 3)).toBe(true);
    expect(perCategory.size).toBe(4);
    // Tie edges carry a navy or burgundy variant, never black.
    const tieEdges = edges.filter(
      (edge) => byCategory.get(edge.target_product.id) === category['ties'],
    );
    expect(tieEdges.length).toBe(3);
    const allTies = [...ties, blackBurgundyTie];
    for (const edge of tieEdges) {
      const tie = allTies.find((entry) => entry.id === edge.target_product.id);
      const black = tie?.variants[0]?.id;
      expect(edge.target_variant_id).not.toBeNull();
      expect(edge.target_variant_id).not.toBe(black);
    }
    // Bidirectional: the tie points back at the suit (origin_detail inverse).
    const firstTie = allTies.find(
      (entry) => entry.id === tieEdges[0]?.target_product.id,
    ) as Product;
    const back = (await edgesOf(firstTie)).find((edge) => edge.target_product.id === suit.id);
    expect(back?.origin_detail).toBe('inverse');

    const fetched = ok<Rule>(await get(`/relation-rule/${rule.id}`, reader));
    expect(fetched.edge_count).toBe(24);
    expect(fetched.last_run?.status).toBe('completed');
  });

  it('re-runs idempotently', async () => {
    const run = ok<Run>(await post(`/relation-rule/${rule.id}/run`, { scope: { full: true } }));
    expect(run.status).toBe('queued');
    const [done] = await drain();
    expect(done?.stats).toMatchObject({ edges_created: 0, edges_updated: 0, edges_removed: 0 });
    expect((await edgesOf(suit)).filter((edge) => edge.origin === 'rule').length).toBe(12);
    const job = ok<Run>(await get(`/merchandising-job/${run.id}`, reader));
    expect(job.status).toBe('completed');
    const listed = ok<{ items: Run[] }>(
      await get(
        `/merchandising-job?filter=${encodeURIComponent(JSON.stringify({ rule_id: { eq: rule.id } }))}`,
      ),
    );
    expect(listed.items.length).toBeGreaterThanOrEqual(3);
  });

  it('stops a running job that is cancelled and keeps the edges as they were', async () => {
    const [gone] = (await edgesOf(suit)).filter((edge) => edge.origin === 'rule');
    await app.inEnvironment(() =>
      db.execute(
        sql`delete from product_relation where id = ${decodePublicId('rel', gone?.id ?? '')}::uuid`,
      ),
    );
    const before = (await edgesOf(suit)).length;
    const run = ok<Run>(await post(`/relation-rule/${rule.id}/run`, { scope: { full: true } }));
    // Holds the run inside its transaction until the test has cancelled it.
    let reached = () => {};
    let release = () => {};
    const inside = new Promise<void>((resolve) => (reached = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const productIds = deps.catalogue.productIds.bind(deps.catalogue);
    const held = vi.spyOn(deps.catalogue, 'productIds').mockImplementationOnce(async (...args) => {
      reached();
      await gate;
      return productIds(...args);
    });
    const working = drain();
    await inside;
    expect(ok<Run>(await post(`/merchandising-job/${run.id}/cancel`)).status).toBe('cancelled');
    release();
    const finished = await working;
    held.mockRestore();
    expect(finished.map((done) => done.status)).toEqual(['cancelled']);
    expect((await edgesOf(suit)).length).toBe(before);
    // A finished job cannot be cancelled, and the rule can run again.
    expect(code(await post(`/merchandising-job/${run.id}/cancel`))?.code).toBe('STATE_TRANSITION');
    ok(await post(`/relation-rule/${rule.id}/run`, { scope: { full: true } }));
    const [again] = await drain();
    expect(again?.stats).toMatchObject({ edges_created: 1 });
  });

  it('refuses new edges above the limit of the environment (§5.1)', async () => {
    await app.inEnvironment(async () => {
      await expect(assertEdgeRoom(app.env.id, 1, 1)).rejects.toMatchObject({
        items: [{ code: 'PLAN_LIMIT_EXCEEDED' }],
      });
      await expect(assertEdgeRoom(app.env.id, 1)).resolves.toBeUndefined();
      await expect(assertEdgeRoom(app.env.id, 0, 1)).resolves.toBeUndefined();
    });
  });

  it('AC-F11-05: a hand-edited edge stays when the rule stops producing it; rejected edges stay rejected', async () => {
    const edges = (await edgesOf(suit)).filter((edge) => edge.origin === 'rule');
    const tieEdges = edges.filter(
      (edge) => byCategory.get(edge.target_product.id) === category['ties'],
    );
    const shoeEdge = edges.find(
      (edge) => byCategory.get(edge.target_product.id) === category['shoes'],
    );
    const edited = ok<Relation>(
      await patch(`/relation/${tieEdges[0]?.id ?? ''}`, { sort_order: 0 }),
    );
    expect(edited.origin).toBe('manual');
    // Removing an automated edge leaves a tombstone (BR-F11-08).
    ok(await del(`/relation/${shoeEdge?.id ?? ''}`, { cascade_inverse: false }));

    // Ties are no longer targets.
    ok(
      await patch(`/relation-rule/${rule.id}`, {
        target_selector: {
          or: ['shirts', 'belts', 'shoes'].map((key) => ({
            field: 'category',
            op: 'in_tree',
            value: [category[key]],
          })),
        },
      }),
    );
    const [done] = await drain();
    expect(done?.status).toBe('completed');
    expect(done?.stats['skipped_rejected']).toBe(1);
    const after = await edgesOf(suit);
    const kept = after.find((edge) => edge.id === edited.id);
    expect(kept?.origin).toBe('manual');
    expect(
      after.filter(
        (edge) =>
          edge.origin === 'rule' && byCategory.get(edge.target_product.id) === category['ties'],
      ),
    ).toEqual([]);
    expect(after.find((edge) => edge.id === shoeEdge?.id)?.status).toBe('rejected');
  });

  it('ranks by sales, rating, margin and co-purchase lift, products without the data last (§5.2.2)', () => {
    const unit = (productId: string) =>
      ({ productId, variantId: null, variants: [] }) as unknown as Unit;
    const candidates = ['a', 'b', 'c'].map((id) => ({
      target: unit(id),
      score: 1,
      params: {},
      conditions: [],
    }));
    const metrics = {
      sales: new Map([
        ['b', { units: 9, revenue: 90 }],
        ['c', { units: 3, revenue: 300 }],
      ]),
      ratings: new Map([
        ['a', 4],
        ['c', 5],
      ]),
      margins: new Map([
        ['a', 10],
        ['b', 40],
      ]),
      lifts: new Map([['s:c', 2]]),
    };
    const by = (key: string, dir: 'asc' | 'desc') =>
      rank(
        { ranking: { order_by: [{ key, dir }] } } as unknown as RuleSpec,
        unit('s'),
        candidates,
        new Map(),
        metrics,
      )
        .map((candidate) => candidate.target.productId)
        .join('');
    expect(by('bestseller_rank_30d', 'asc')).toBe('bca');
    expect(by('revenue_30d', 'desc')).toBe('cba');
    expect(by('rating', 'desc')).toBe('cab');
    expect(by('margin_pct', 'desc')).toBe('bac');
    expect(by('margin_pct', 'asc')).toBe('abc');
    expect(by('copurchase_lift', 'desc')).toBe('cab');
  });

  it('previews an unsaved rule with per-condition results', async () => {
    const preview = ok<{
      sources_matched: number;
      estimated_edges: number;
      samples: {
        source: { id: string };
        targets: { match_score: number; conditions: { kind: string; result: boolean }[] }[];
      }[];
    }>(
      await post(
        '/relation-rule/preview',
        { ...suitsRule(), name: undefined, sample_source_product_ids: [suit.id] },
        reader,
      ),
    );
    expect(preview.sources_matched).toBe(1);
    expect(preview.samples[0]?.source.id).toBe(suit.id);
    expect(preview.samples[0]?.targets.length).toBe(12);
    expect(preview.samples[0]?.targets[0]?.match_score).toBe(0.8);
    expect(preview.samples[0]?.targets[0]?.conditions.map((entry) => entry.kind)).toContain(
      'price_ratio',
    );
    expect(preview.estimated_edges).toBe(24);
  });

  it('pauses with remove_edges: rule edges go, manual and rejected ones stay', async () => {
    const paused = ok<{ rule: Rule; removed_edges: number }>(
      await post(`/relation-rule/${rule.id}/pause`, { remove_edges: true }),
    );
    expect(paused.rule.status).toBe('paused');
    expect(paused.removed_edges).toBeGreaterThan(0);
    const after = await edgesOf(suit);
    expect(after.filter((edge) => edge.origin === 'rule' && edge.status !== 'rejected')).toEqual(
      [],
    );
    expect(after.some((edge) => edge.origin === 'manual')).toBe(true);
    expect(after.some((edge) => edge.status === 'rejected')).toBe(true);
    expect(code(await post(`/relation-rule/${rule.id}/pause`))?.code).toBe('STATE_TRANSITION');
    expect(code(await post(`/relation-rule/${rule.id}/run`))?.code).toBe('STATE_TRANSITION');
    const removed = ok<{ removed_edges: number }>(await del(`/relation-rule/${rule.id}`));
    expect(removed.removed_edges).toBe(0);
    expect((await get(`/relation-rule/${rule.id}`)).status).toBe(404);
  });
});

describe('product and variant upgrades (§8.3.1)', () => {
  const inCategory = () => ({ field: 'category', op: 'in_tree', value: [category['laptops']] });
  let laptopType: string;
  let sizeId: string;
  const size: Record<string, string> = {};

  beforeAll(async () => {
    category['laptops'] = ok<{ id: string }>(
      await post('/category', { name: uniqueName('laptops') }),
      201,
    ).id;
    sizeId = ok<{ id: string }>(
      await post('/attribute', { name: 'Storage', slug: 'storage', input_type: 'dropdown' }),
      201,
    ).id;
    for (const name of ['256', '512', '1024']) {
      size[name] = ok<{ id: string }>(
        await post('/attribute-value', { attribute: sizeId, name }),
        201,
      ).id;
    }
    laptopType = ok<{ id: string }>(
      await post('/product-type', {
        name: uniqueName('Laptop'),
        has_variants: true,
        variant_attributes: [
          { attribute: sizeId, is_variant_selection: true },
          { attribute: colorId, is_variant_selection: true },
        ],
      }),
      201,
    ).id;
  });

  const laptop = (name: string, price: string, options: [string, string][] = [['256', 'black']]) =>
    makeProduct({
      name,
      type: laptopType,
      category: category['laptops'] as string,
      price,
      variants: options.map(([storage, colorName]) => [
        { attribute: sizeId, dropdown: { value: size[storage] } },
        { attribute: colorId, dropdown: { value: color[colorName] } },
      ]),
    });

  it('links a product to a dearer one of its category and type, and picks up a new target', async () => {
    const basic = await laptop('Laptop basic', '1000.00');
    const plus = await laptop('Laptop plus', '1400.00');
    await laptop('Laptop max', '4000.00');
    const created = ok<Rule>(
      await post('/relation-rule', {
        name: uniqueName('Better laptop'),
        template_key: 'product_upgrade',
        relation_type: 'upsell',
        source_selector: inCategory(),
        target_selector: inCategory(),
        match_conditions: [
          { kind: 'same_leaf_category', required: true },
          { kind: 'same_product_type', required: true },
          { kind: 'price_ratio', min: 1.1, max: 1.8, required: true },
        ],
      }),
      201,
    );
    ok(await post(`/relation-rule/${created.id}/activate`));
    await drain();
    const targets = async () =>
      (await edgesOf(basic, 'upsell')).map((edge) => edge.target_product.id).sort();
    expect(await targets()).toEqual([plus.id]);

    // A new product reaches the sources it is a target of without a full run.
    const pro = await laptop('Laptop pro', '1500.00');
    await app.inEnvironment(() => queueProductChanges([decodePublicId('prd', pro.id) as string]));
    const runs = await drain();
    expect(runs.every((run) => run.trigger === 'product_change')).toBe(true);
    expect(await targets()).toEqual([plus.id, pro.id].sort());
    ok(await post(`/relation-rule/${created.id}/pause`, { remove_edges: true }));
  });

  it('links each variant to the next value up, in the same color', async () => {
    const product = await laptop('Laptop sizes', '900.00', [
      ['256', 'black'],
      ['256', 'white'],
      ['1024', 'white'],
      ['1024', 'black'],
      ['512', 'black'],
    ]);
    const [black256, white256, white1024, black1024, black512] = product.variants.map(
      (variant) => variant.id,
    );
    const body = {
      name: uniqueName('More storage'),
      template_key: 'variant_upgrade',
      relation_type: 'upsell',
      source_selector: inCategory(),
      target_selector: inCategory(),
      match_conditions: [
        { kind: 'next_value', attribute: 'storage', values: ['256', '512', '1024'] },
        { kind: 'attribute_equal', source_attribute: 'color', target_attribute: 'color' },
      ],
    };
    expect(
      code(await post('/relation-rule', { ...body, relation_type: 'complementary' }))?.field,
    ).toBe('relation_type');
    expect(code(await post('/relation-rule', { ...body, bidirectional: true }))?.field).toBe(
      'bidirectional',
    );
    const created = ok<Rule>(await post('/relation-rule', body), 201);
    ok(await post(`/relation-rule/${created.id}/activate`));
    await drain();
    const steps = (await edgesOf(product, 'upsell')).map(
      (edge) => `${edge.source_variant_id ?? ''} ${edge.target_variant_id ?? ''}`,
    );
    expect(steps.sort()).toEqual(
      [
        [black256, black512],
        [black512, black1024],
        [white256, white1024],
      ]
        .map((pair) => pair.join(' '))
        .sort(),
    );
    ok(await del(`/relation-rule/${created.id}`));
  });
});
