import { decodePublicId, type Journey } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audienceCompareTick } from '../src/automations/audiences.js';
import { AutomationsModule } from '../src/automations/automations.module.js';
import { JourneysModule } from '../src/journeys/journeys.module.js';
import { errorOf, type Json } from './support/catalog-app.js';
import { ok, startJourneyApp, type JourneyApp } from './support/journey-app.js';

/** Audiences (F19.5) and the automation engine (F19.14) together, with nothing injected. */

let t: JourneyApp;
let mail: string;
const DAY = 86_400_000;

const tagged = (tag: string) => ({
  type: 'attribute',
  attribute: 'custom.tags',
  operator: 'contains_any',
  value: [tag],
});
const call = (method: string, path: string, body?: Json) =>
  t.app.call(t.admin, method as 'POST', path, body);
const engine = () => t.app.app.get(JourneysModule, { strict: false }).engine;

async function audience(name: string, tag: string): Promise<string> {
  const definition = {
    version: 1,
    root: { type: 'group', op: 'and', conditions: [tagged(tag)] },
  };
  return ok<{ id: string }>(await call('POST', '/segment', { name, definition }), 201).id;
}
async function person(tags: string[]) {
  const made = await t.customer();
  ok(await call('PATCH', `/customer/${made.id}`, { tags }));
  return made;
}
async function automation(segmentId: string, conditions: object[], members: boolean) {
  const journey = ok<Journey>(
    await call('POST', '/journey', {
      name: `Audience ${segmentId}`,
      trigger_config: {
        type: 'segment_entered',
        segment_id: segmentId,
        include_current_members: members,
      },
    }),
    201,
  );
  ok(
    await call('POST', `/journey/${journey.id}/draft-save`, {
      graph: {
        schema_version: 1,
        nodes: [
          { id: 'start', type: 'trigger', config: {} },
          {
            id: 'check',
            type: 'condition',
            config: { conditions: { type: 'group', op: 'and', conditions } },
          },
          {
            id: 'mail',
            type: 'send_email',
            config: { template_id: mail, topic_id: t.promotions },
          },
          {
            id: 'rest',
            type: 'delay',
            config: { mode: 'duration', duration: { amount: 1, unit: 'hour' } },
          },
        ],
        edges: [
          { from: 'start', port: 'next', to: 'check' },
          { from: 'check', port: 'true', to: 'mail' },
          { from: 'check', port: 'false', to: 'rest' },
        ],
      },
    }),
  );
  return journey;
}
const publish = (journey: Journey) => call('POST', `/journey/${journey.id}/publish`, {});

/** Who went through the automation, and whether the check let them on to the email. */
const passed = (journey: Journey) =>
  t.app.inEnvironment(async () => {
    const found = await db.execute<{ customer: string; mailed: boolean }>(sql`
      select e.customer_id::text as customer,
             exists (select 1 from journey_step_execution s
                      where s.enrollment_id = e.id and s.node_id = 'mail') as mailed
        from journey_enrollment e
       where e.journey_id = ${decodePublicId('jrn', journey.id)}::uuid`);
    return Object.fromEntries(found.rows.map((row) => [row.customer, row.mailed]));
  });

beforeAll(async () => {
  t = await startJourneyApp('journey-audiences', {}, [
    'segments:read',
    'segments:write',
    'segments:delete',
  ]);
  mail = await t.template('hello', '<p>Hello</p>');
}, 300_000);
afterAll(async () => {
  await t.app.stop();
});

describe('audiences in automations', () => {
  it('starts for current members and asks the check of the same rules', async () => {
    const vip = await audience('VIP', 'vip');
    const gold = await audience('Gold', 'gold');
    const both = await person(['vip', 'gold', 'news']);
    const onlyVip = await person(['vip', 'news']);
    const other = await person(['gold', 'news']);
    const journey = await automation(
      vip,
      [tagged('news'), { type: 'segment', operator: 'in', value: [gold] }],
      true,
    );
    ok(await publish(journey));
    await engine().tick();
    expect(await passed(journey)).toEqual({ [both.uuid]: true, [onlyVip.uuid]: false });
    expect(Object.keys(await passed(journey))).not.toContain(other.uuid);
  });

  it('compares the audiences of live automations, and keeps them from being deleted', async () => {
    const segment = await audience('Fans', 'fan');
    await person(['fan']);
    const journey = await automation(segment, [tagged('fan')], false);
    ok(await publish(journey));
    expect(errorOf(await call('DELETE', `/segment/${segment}`))?.code).toBe('DEPENDENCY');

    const usage = t.app.app.get(AutomationsModule, { strict: false }).audienceUsage;
    await audienceCompareTick(usage, t.clock.now);
    const fresh = await person(['fan']);
    t.clock.now = new Date(t.clock.now.getTime() + DAY);
    await audienceCompareTick(usage, t.clock.now);
    const entered = (await t.app.eventsOf('segment.entered'))
      .map((event) => event.data as Json)
      .filter((data) => data['segment_id'] === segment);
    expect(entered.map((data) => data['customer_id'])).toEqual([fresh.id]);
  });

  it('refuses an unknown audience and an unknown rule', async () => {
    const codes = async (journey: Journey) =>
      (
        errorOf(await publish(journey))?.details as { errors: { code: string }[] } | undefined
      )?.errors.map((problem) => problem.code);
    expect(await codes(await automation('seg_unknown', [tagged('x')], false))).toContain(
      'JRN_SEGMENT_INVALID',
    );
    const known = await audience('Known', 'known');
    expect(await codes(await automation(known, [{ type: 'moon_phase' }], false))).toContain(
      'JRN_INVALID_CONFIG',
    );
  });
});
