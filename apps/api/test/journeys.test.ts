import type { Journey, JourneyVersion } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorOf, type ApiResult, type Json } from './support/catalog-app.js';
import { ok, startJourneyApp, type JourneyApp } from './support/journey-app.js';

/**
 * F19.13 part 1: the automation model, its draft, validation (AC-F19-27, 28) and publishing.
 */

let t: JourneyApp;
let cartTemplate: string;
let plainTemplate: string;

const audiences = {
  exists: () => Promise.resolve(true),
  currentMembers: () => Promise.resolve([]),
};

const email = (id: string, template: string, extra: object = {}) => ({
  id,
  type: 'send_email',
  config: { template_id: template, topic_id: t.promotions, ...extra },
});
const graph = (nodes: object[], edges: [string, string, string][]) => ({
  schema_version: 1,
  nodes: [{ id: 'start', type: 'trigger', config: {} }, ...nodes],
  edges: edges.map(([from, port, to]) => ({ from, port, to })),
});
const cartTrigger = { type: 'event', event: 'checkout.abandoned' };

async function create(name: string, trigger_config: object = cartTrigger) {
  return ok<Journey>(await t.app.call(t.admin, 'POST', '/journey', { name, trigger_config }), 201);
}
const save = (id: string, body: Json) =>
  t.app.call(t.admin, 'POST', `/journey/${id}/draft-save`, body);
const publish = (id: string, token = t.admin) =>
  t.app.call(token, 'POST', `/journey/${id}/publish`, {});

const problems = (result: ApiResult) =>
  (errorOf(result)?.details as { errors: { code: string }[] } | undefined)?.errors ?? [];

beforeAll(async () => {
  t = await startJourneyApp('journeys', { audiences });
  cartTemplate = await t.template('cart', '<a href="{{ checkout.recovery_url }}">Your cart</a>');
  plainTemplate = await t.template('plain', '<p>Hello</p>');
}, 240_000);

afterAll(async () => {
  await t.app.stop();
});

describe('automation definitions', () => {
  it('starts with a draft, a trigger step and an exit on order (BR-F19-159)', async () => {
    const journey = await create('Carts');
    expect(journey).toMatchObject({ status: 'draft', has_draft: true, message_class: 'marketing' });
    const draft = ok<JourneyVersion>(
      await t.app.call(t.admin, 'GET', `/journey/${journey.id}/draft-get`),
    );
    expect(draft.graph.nodes.map((node) => node.id)).toEqual(['start']);
    expect(draft.exit_conditions).toEqual([{ type: 'event', event: 'order.created', where: [] }]);
  });

  it('refuses an unconnected condition branch with the step id (AC-F19-27)', async () => {
    const journey = await create('Branches');
    ok(
      await save(journey.id, {
        graph: graph(
          [
            {
              id: 'c1',
              type: 'condition',
              config: {
                conditions: {
                  type: 'group',
                  op: 'and',
                  conditions: [
                    { type: 'context', path: 'checkout.total.amount', operator: 'gte', value: 10 },
                  ],
                },
              },
            },
            email('m1', cartTemplate),
          ],
          [
            ['start', 'next', 'c1'],
            ['c1', 'true', 'm1'],
          ],
        ),
      }),
    );
    const result = await publish(journey.id);
    expect(result.status).toBe(422);
    expect(errorOf(result)?.code).toBe('JOURNEY_VALIDATION_FAILED');
    expect(problems(result)).toContainEqual(
      expect.objectContaining({ code: 'JRN_PORT_REQUIRED', node_id: 'c1' }),
    );
  });

  it('refuses a cart template behind an audience trigger (AC-F19-28)', async () => {
    const journey = await create('Audience', { type: 'segment_entered', segment_id: 'seg_1' });
    ok(
      await save(journey.id, {
        graph: graph([email('m1', cartTemplate)], [['start', 'next', 'm1']]),
      }),
    );
    const result = await publish(journey.id);
    expect(problems(result)).toContainEqual(
      expect.objectContaining({ code: 'JRN_TEMPLATE_CONTEXT_MISSING', node_id: 'm1' }),
    );
  });

  it('publishes, keeps the published version unchanged and versions the next draft', async () => {
    const journey = await create('Live');
    const definition = graph([email('m1', plainTemplate)], [['start', 'next', 'm1']]);
    ok(await save(journey.id, { graph: definition }));
    const live = ok<Journey>(await publish(journey.id));
    expect(live).toMatchObject({ status: 'active', active_version_number: 1, has_draft: false });
    expect(await t.app.eventsOf('journey.version.published')).toHaveLength(1);

    const draft = ok<JourneyVersion>(await save(journey.id, { priority: 1, graph: definition }));
    expect(draft).toMatchObject({ version_number: 2, status: 'draft' });
    await expect(
      t.app.inEnvironment(() =>
        db
          .update(schema.journeyVersion)
          .set({ change_note: 'edited' })
          .where(sql`status = 'published'`),
      ),
    ).rejects.toThrow();
  });

  it('needs automations:publish to change something live (BR-F19-166)', async () => {
    const writer = await t.app.seedKey(['automations:read', 'automations:write']);
    const journey = await create('Guarded');
    ok(
      await save(journey.id, {
        graph: graph([email('m1', plainTemplate)], [['start', 'next', 'm1']]),
      }),
    );
    expect((await publish(journey.id, writer)).status).toBe(403);
    ok(await publish(journey.id));
    const renamed = await t.app.call(writer, 'PATCH', `/journey/${journey.id}`, { name: 'x' });
    expect(renamed.status).toBe(403);
  });

  it('keeps where the cards stand without a new version or the right to publish', async () => {
    const writer = await t.app.seedKey(['automations:read', 'automations:write']);
    const journey = await create('Arranged');
    ok(
      await save(journey.id, {
        graph: graph([email('m1', plainTemplate)], [['start', 'next', 'm1']]),
      }),
    );
    ok(await publish(journey.id));
    const read = async () =>
      ok<Journey & { layout: unknown }>(await t.app.call(t.admin, 'GET', `/journey/${journey.id}`));
    const before = await read();
    expect(before.layout).toBeNull();

    const layout = { start: { x: 0, y: 0 }, m1: { x: 320, y: 140 } };
    ok(await t.app.call(writer, 'PATCH', `/journey/${journey.id}`, { layout }));
    const after = await read();
    expect(after.layout).toEqual(layout);
    expect(after.has_draft).toBe(before.has_draft);
    expect(after.active_version_number).toBe(before.active_version_number);

    // With anything else in the same call, a live automation needs the right to publish.
    const mixed = await t.app.call(writer, 'PATCH', `/journey/${journey.id}`, {
      layout,
      name: 'Renamed',
    });
    expect(mixed.status).toBe(403);
    ok(await t.app.call(writer, 'PATCH', `/journey/${journey.id}`, { layout: null }));
    expect((await read()).layout).toBeNull();
  });

  it('pauses, resumes and stops; a stopped automation is not editable', async () => {
    const journey = await create('Lifecycle');
    ok(
      await save(journey.id, {
        graph: graph([email('m1', plainTemplate)], [['start', 'next', 'm1']]),
      }),
    );
    ok(await publish(journey.id));
    const post = (action: string, body: Json = {}) =>
      t.app.call(t.admin, 'POST', `/journey/${journey.id}/${action}`, body);
    expect(ok<Journey>(await post('pause')).status).toBe('paused');
    expect(ok<Journey>(await post('resume')).status).toBe('active');
    expect(ok<Journey>(await post('stop', { mode: 'exit_all' })).status).toBe('stopped');
    expect(errorOf(await save(journey.id, {}))?.code).toBe('JOURNEY_NOT_EDITABLE');
    expect(errorOf(await post('pause'))?.code).toBe('STATE_TRANSITION');
  });

  it('lists by status filter with a total', async () => {
    const journey = await create('Listed by status');
    const list = async (query: string) =>
      ok<{ items: Journey[]; total_count: number }>(
        await t.app.call(t.admin, 'GET', `/journey?include_total=true&${query}`),
      );
    const filter = (status: string) =>
      `filter=${encodeURIComponent(JSON.stringify({ status: { in: [status] } }))}`;
    const drafts = await list(`${filter('draft')}&search=Listed`);
    expect(drafts.items.map((item) => item.id)).toEqual([journey.id]);
    expect(drafts.total_count).toBe(1);
    expect((await list(`${filter('active')}&search=Listed`)).total_count).toBe(0);
  });
});
