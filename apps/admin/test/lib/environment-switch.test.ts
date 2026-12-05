import { describe, expect, it } from 'vitest';
import { environmentSwitchHref, mapChannelParam } from '../../src/features/dashboard';

const production = [
  { id: 'chn_pl_prod', slug: 'pl' },
  { id: 'chn_eu_prod', slug: 'eu' },
];
const staging = [
  { id: 'chn_pl_stg', slug: 'pl' },
  { id: 'chn_eu_stg', slug: 'eu' },
];
const target = { orgSlug: 'demo', storeSlug: 'webshop', envSlug: 'staging' };

function href(overrides: Partial<Parameters<typeof environmentSwitchHref>[0]> = {}) {
  return environmentSwitchHref({
    pathname: '/demo/webshop/production/orders',
    search: '?filter=abc&sort=-created_at',
    target,
    sourceChannels: production,
    targetChannels: staging,
    hasRoute: () => true,
    ...overrides,
  });
}

describe('mapChannelParam', () => {
  it('maps channel ids by slug', () => {
    expect(mapChannelParam('chn_eu_prod,chn_pl_prod', production, staging)).toBe(
      'chn_eu_stg,chn_pl_stg',
    );
  });

  it('drops channels the target does not have', () => {
    expect(
      mapChannelParam('chn_pl_prod', production, [{ id: 'chn_eu_stg', slug: 'eu' }]),
    ).toBeNull();
    expect(mapChannelParam('chn_pl_prod,chn_eu_prod', production, [staging[1]!])).toBe(
      'chn_eu_stg',
    );
  });
});

describe('environmentSwitchHref (AC-F25-03)', () => {
  it('keeps the section and the list state', () => {
    expect(href()).toBe('/demo/webshop/staging/orders?filter=abc&sort=-created_at');
  });

  it('carries the channel over by slug', () => {
    expect(href({ search: '?filter=abc&channel=chn_pl_prod' })).toBe(
      '/demo/webshop/staging/orders?filter=abc&channel=chn_pl_stg',
    );
  });

  it('removes a channel the target lacks', () => {
    expect(href({ search: '?channel=chn_pl_prod', targetChannels: [staging[1]!] })).toBe(
      '/demo/webshop/staging/orders',
    );
  });

  it('keeps nested entity paths', () => {
    expect(href({ pathname: '/demo/webshop/production/orders/ord_1', search: '' })).toBe(
      '/demo/webshop/staging/orders/ord_1',
    );
  });

  it('goes Home when the target has no such route', () => {
    expect(href({ hasRoute: () => false })).toBe('/demo/webshop/staging');
  });

  it('goes Home from Home', () => {
    expect(href({ pathname: '/demo/webshop/production', search: '?x=1' })).toBe(
      '/demo/webshop/staging',
    );
  });
});
