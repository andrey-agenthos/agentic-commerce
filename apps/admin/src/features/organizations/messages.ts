import { defineMessage } from '../../shared/i18n';

export const organizationMessages = {
  switcherLabel: defineMessage({ key: 'org.switcher.label', source: 'Switch organization' }),
  createNew: defineMessage({ key: 'org.switcher.create', source: 'Create organization' }),
  suspendedSuffix: defineMessage({ key: 'org.switcher.suspended', source: '{name} (suspended)' }),
  create: {
    title: defineMessage({ key: 'org.create.title', source: 'Create your organization' }),
    intro: defineMessage({
      key: 'org.create.intro',
      source: 'An organization groups your stores, people and billing.',
    }),
    name: defineMessage({ key: 'org.create.name', source: 'Organization name' }),
    slug: defineMessage({ key: 'org.create.slug', source: 'Address (optional)' }),
    region: defineMessage({ key: 'org.create.region', source: 'Data region' }),
    regionEu: defineMessage({ key: 'org.create.region_eu', source: 'European Union' }),
    regionUs: defineMessage({ key: 'org.create.region_us', source: 'United States' }),
    submit: defineMessage({ key: 'org.create.submit', source: 'Create organization' }),
    submitting: defineMessage({ key: 'org.create.submitting', source: 'Creating…' }),
    failed: defineMessage({
      key: 'org.create.failed',
      source: 'The organization could not be created. {reason}',
    }),
  },
  overview: {
    title: defineMessage({ key: 'org.overview.title', source: 'Overview' }),
    noStores: defineMessage({
      key: 'org.overview.no_stores',
      source: 'No stores yet.',
    }),
  },
} as const;
