import { DEFAULT_MERCHANDISING_SETTINGS } from '@commerce/contracts';
import { db, schema, sql } from '@commerce/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMiningSettings } from '../src/merchandising/mining.js';
import { startCatalogApp, type CatalogApp, type Json } from './support/catalog-app.js';

/**
 * F11.18 merchandising settings (§5.14): defaults without a row, a partial update with its event
 * and audit entry, validation, optimistic versions, permissions, and the engine reading the row.
 */

let app: CatalogApp;
let admin: string;
let reader: string;

type Settings = {
  settings: typeof DEFAULT_MERCHANDISING_SETTINGS;
  version: number;
  updated_at: string | null;
};

const get = (key = admin) => app.call(key, 'GET', '/merchandising-settings');
const patch = (body: Json, key = admin) => app.call(key, 'PATCH', '/merchandising-settings', body);
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller names the body shape
const ok = <T>(result: { status: number; body: Json }, status = 200): T => {
  expect(result.status, JSON.stringify(result.body)).toBe(status);
  return result.body as unknown as T;
};
const failure = (result: { status: number; body: Json }) =>
  (result.body as { errors: { code: string; field?: string }[] }).errors[0];

beforeAll(async () => {
  app = await startCatalogApp({ slug: 'merch-settings' });
  admin = await app.seedKey(['merchandising:read', 'merchandising:write']);
  reader = await app.seedKey(['merchandising:read']);
});

afterAll(() => app.stop());

describe('merchandising_settings (F11.18)', () => {
  it('answers the defaults while the environment has no row', async () => {
    const answer = ok<Settings>(await get(reader));
    expect(answer.settings).toEqual(DEFAULT_MERCHANDISING_SETTINGS);
    expect(answer.version).toBe(0);
    expect(answer.updated_at).toBeNull();
  });

  it('replaces only the sections given, with an event and an audit entry', async () => {
    const weights = { ...DEFAULT_MERCHANDISING_SETTINGS.origin_weights, coview: 0.5 };
    const labels = { color_match: { bs: 'Slaže se uz {{color}}' } };
    const answer = ok<Settings>(await patch({ origin_weights: weights, reason_labels: labels }));
    expect(answer.version).toBe(1);
    expect(answer.settings.origin_weights.coview).toBe(0.5);
    expect(answer.settings.reason_labels).toEqual(labels);
    expect(answer.settings.copurchase).toEqual(DEFAULT_MERCHANDISING_SETTINGS.copurchase);

    const events = await app.eventsOf('merchandising.settings.updated');
    expect(events).toHaveLength(1);
    expect((events[0]?.data as { changed_sections: string[] }).changed_sections.sort()).toEqual([
      'origin_weights',
      'reason_labels',
    ]);
    const audit = await app.inEnvironment(() =>
      db
        .select()
        .from(schema.auditLogEntry)
        .where(sql`${schema.auditLogEntry.operation} = 'merchandising_settings.update'`),
    );
    expect(audit).toHaveLength(1);

    // The same values again change nothing: no new version, no event.
    const again = ok<Settings>(await patch({ origin_weights: weights }));
    expect(again.version).toBe(1);
    expect(await app.eventsOf('merchandising.settings.updated')).toHaveLength(1);
  });

  it('feeds the next co-purchase run', async () => {
    const copurchase = { ...DEFAULT_MERCHANDISING_SETTINGS.copurchase, min_pair_orders: 7 };
    ok<Settings>(await patch({ copurchase, expected_version: 1 }));
    const mining = await app.inEnvironment(() => loadMiningSettings());
    expect(mining.copurchase.min_pair_orders).toBe(7);
    expect(mining.originWeights['coview']).toBe(0.5);
  });

  it('refuses a stale version, a recent window longer than the window, and a reader', async () => {
    const stale = await patch({ default_cache_ttl_seconds: 60, expected_version: 1 });
    expect(stale.status).toBe(409);

    const copurchase = {
      ...DEFAULT_MERCHANDISING_SETTINGS.copurchase,
      window_days: 30,
      recent_window_days: 60,
    };
    const invalid = await patch({ copurchase });
    expect(invalid.status).toBe(422);
    expect(failure(invalid)).toMatchObject({
      code: 'INVALID',
      field: 'copurchase.recent_window_days',
    });

    const weights = { ...DEFAULT_MERCHANDISING_SETTINGS.origin_weights, manual: 2 };
    expect((await patch({ origin_weights: weights })).status).toBe(422);

    expect((await patch({ default_cache_ttl_seconds: 60 }, reader)).status).toBe(403);
  });
});
