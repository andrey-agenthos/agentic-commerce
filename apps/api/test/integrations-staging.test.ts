import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdapterRegistry } from '../src/integrations/adapters.js';
import { errorOf, startCatalogApp, type CatalogApp } from './support/catalog-app.js';

/** F24.2 mode rules in a non-production environment (BR-F24-11, BR-F24-12, AC-F24-07). */

let app: CatalogApp;
let key: string;
const post = (body: Record<string, unknown>) =>
  app.call(key, 'POST', '/integration-connection', body);

beforeAll(async () => {
  app = await startCatalogApp({
    slug: 'integrations-staging',
    kind: 'staging',
    integrations: { adapters: new AdapterRegistry() },
  });
  key = await app.seedKey(['integrations:read', 'integrations:write']);
}, 180_000);
afterAll(() => app.stop());

describe('connection modes outside production', () => {
  it('rejects live mode in a staging environment (AC-F24-07)', async () => {
    const rejected = await post({ name: 'Monri live', definition_key: 'monri', mode: 'live' });
    expect(rejected.status).toBe(422);
    expect(errorOf(rejected)?.field).toBe('mode');
    expect(JSON.stringify(rejected.body)).toContain('live_mode_not_allowed_in_non_production');
  });

  it('forces test mode when the connector supports it', async () => {
    const created = await post({ name: 'Monri default', definition_key: 'monri' });
    expect(created.status).toBe(201);
    expect(created.body['mode']).toBe('test');
  });
});
