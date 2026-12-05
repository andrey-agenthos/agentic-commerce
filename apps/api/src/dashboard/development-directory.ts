import { encodePublicId, type DashboardContext, type SwitchTargets } from '@commerce/contracts';
import type { DashboardDirectory } from './ports.js';

const ORGANIZATION = { name: 'Demo Trgovina', slug: 'demo' };
const STORE = { name: 'Demo Store', slug: 'webshop' };

const ENVIRONMENT_NAMES = {
  production: { name: 'Production', slug: 'production' },
  staging: { name: 'Staging', slug: 'staging' },
  development: { name: 'Development', slug: 'development' },
  sandbox: { name: 'Sandbox', slug: 'sandbox' },
} as const;

const CHANNELS: DashboardContext['channels'] = [
  {
    id: 'chn_ba',
    name: 'Bosnia and Herzegovina',
    slug: 'ba',
    code: 'BA',
    currency: 'BAM',
    color: '#5B5BD6',
    status: 'active',
  },
  {
    id: 'chn_eu',
    name: 'European Union',
    slug: 'eu',
    code: 'EU',
    currency: 'EUR',
    color: '#12A594',
    status: 'active',
  },
];

/** A fixed demo tenant for local development until F01/F02 provide the real directory. */
export const developmentDirectory: DashboardDirectory = {
  context({ environment, principal }) {
    const names = ENVIRONMENT_NAMES[environment.kind];
    return Promise.resolve({
      organization: { id: encodePublicId('org', environment.organizationId), ...ORGANIZATION },
      store: { id: encodePublicId('sto', environment.storeId), ...STORE },
      environment: {
        id: encodePublicId('env', environment.id),
        ...names,
        type: environment.kind,
        region: 'eu',
        status: 'active',
        banner:
          environment.kind === 'production'
            ? null
            : { data_may_be_reset: environment.kind === 'sandbox' },
      },
      user: {
        id: principal.actor.id ?? 'system',
        name: 'Demo Staff',
        avatar: null,
        dashboard_language: 'en',
        locale: 'en',
        timezone: 'Europe/Sarajevo',
      },
      i18n: {
        language: 'en',
        formatting_locale: 'en',
        direction: 'ltr',
        catalog_manifest: {},
        overrides_etag: null,
      },
      channel_scope: { restricted: false, channel_ids: CHANNELS.map((channel) => channel.id) },
      channels: CHANNELS,
      plan: { key: 'growth', entitlements: {} },
      store_settings: {
        store_name: STORE.name,
        timezone: 'Europe/Sarajevo',
        logo_url: null,
        logo_dark_url: null,
        weight_unit: 'kg',
        dimension_unit: 'cm',
      },
      content_locales: ['bs', 'hr', 'sr'],
      default_locale: 'bs',
      feature_flags: {},
    });
  },

  switchTargets({ principal }) {
    const organizationId = encodePublicId('org', principal.organizationId);
    const storeId = 'sto_demo';
    const targets: SwitchTargets = {
      organizations: [{ id: organizationId, ...ORGANIZATION }],
      stores: [
        {
          id: storeId,
          organization_id: organizationId,
          ...STORE,
          logo_url: null,
          logo_dark_url: null,
        },
      ],
      environments: (['production', 'staging'] as const).map((type) => ({
        id: `env_demo_${type}`,
        store_id: storeId,
        ...ENVIRONMENT_NAMES[type],
        type,
        region: 'eu',
        status: 'active' as const,
      })),
    };
    return Promise.resolve(targets);
  },
};
