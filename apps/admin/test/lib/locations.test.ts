import type { SwitchTargets } from '@commerce/contracts';
import { describe, expect, it } from 'vitest';
import {
  defaultEnvironment,
  pageTitle,
  resolveStoreLocation,
  splitStorePath,
} from '../../src/features/dashboard';

const targets: SwitchTargets = {
  organizations: [{ id: 'org_1', name: 'Demo', slug: 'demo' }],
  stores: [
    {
      id: 'sto_1',
      organization_id: 'org_1',
      name: 'Shop',
      slug: 'webshop',
      logo_url: null,
      logo_dark_url: null,
    },
  ],
  environments: [
    {
      id: 'env_s',
      store_id: 'sto_1',
      name: 'Staging',
      slug: 'staging',
      type: 'staging',
      region: 'eu',
      status: 'active',
    },
    {
      id: 'env_p',
      store_id: 'sto_1',
      name: 'Production',
      slug: 'production',
      type: 'production',
      region: 'eu',
      status: 'active',
    },
  ],
};

describe('splitStorePath', () => {
  it('splits slugs and section', () => {
    expect(splitStorePath('/demo/webshop/staging/orders/ord_1')).toEqual({
      location: { orgSlug: 'demo', storeSlug: 'webshop', envSlug: 'staging' },
      rest: '/orders/ord_1',
    });
  });

  it('is not a store path for the org dashboard or the account', () => {
    expect(splitStorePath('/o/demo/stores')).toBeNull();
    expect(splitStorePath('/account/profile/security')).toBeNull();
    expect(splitStorePath('/demo/webshop')).toBeNull();
  });
});

describe('resolveStoreLocation', () => {
  it('maps slugs to ids', () => {
    const resolved = resolveStoreLocation(targets, {
      orgSlug: 'demo',
      storeSlug: 'webshop',
      envSlug: 'staging',
    });
    expect(resolved?.environment.id).toBe('env_s');
  });

  it('is null for a slug the user cannot open', () => {
    expect(
      resolveStoreLocation(targets, { orgSlug: 'demo', storeSlug: 'webshop', envSlug: 'nope' }),
    ).toBeNull();
  });
});

describe('defaultEnvironment', () => {
  it('prefers production', () => {
    expect(defaultEnvironment(targets, 'sto_1')?.id).toBe('env_p');
  });
});

describe('pageTitle (BR-F25-05)', () => {
  it('prefixes non-production environments', () => {
    expect(pageTitle({ environmentType: 'staging', page: 'Orders', store: 'Shop' })).toBe(
      '[STAGING] Orders · Shop',
    );
    expect(pageTitle({ environmentType: 'sandbox', page: null, store: 'Shop' })).toBe(
      '[SANDBOX] Shop',
    );
  });

  it('leaves production unprefixed', () => {
    expect(pageTitle({ environmentType: 'production', page: 'Orders', store: 'Shop' })).toBe(
      'Orders · Shop',
    );
  });
});
