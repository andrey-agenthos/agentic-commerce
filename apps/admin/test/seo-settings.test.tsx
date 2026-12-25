import { SAMPLE_SEO_SETTINGS } from '@commerce/contracts';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';
import {
  robotsWarnings,
  seoPatchOf as patchOf,
  seoValuesOf as valuesOf,
} from '../src/features/content';

/** F21.4, F21.9: Settings › SEO (§12.8), its tabs over seo_settings.get/update. */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/seo';
const SETTINGS = {
  ...SAMPLE_SEO_SETTINGS,
  title_templates: {
    ...SAMPLE_SEO_SETTINGS.title_templates,
    product: { default: '{name} | {store_name}', sr: '{name} – kupi | {store_name}' },
  },
  version: 3,
};

type Call = { url: string; method: string; body: unknown };

function render(
  search: string,
  permissions: string[],
  calls: Call[],
  answer?: (call: Call) => Response | undefined,
) {
  return renderDashboard(`${PATH}${search}`, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
      const call = { url, method, body };
      calls.push(call);
      const custom = answer?.(call);
      if (custom) return custom;
      if (url.startsWith('/env/api/seo-settings')) {
        return method === 'PATCH'
          ? json(200, { ...SETTINGS, ...(body as object), version: 4 })
          : json(200, SETTINGS);
      }
      return undefined;
    },
  });
}

describe('SEO settings form', () => {
  it('keeps the locale variants stored through the API', () => {
    const values = valuesOf(SETTINGS);
    expect(values.titles.product).toBe('{name} | {store_name}');
    values.titles.product = 'Kupi {name}';
    values.meta_description = '';
    const patch = patchOf(values, SETTINGS);
    expect(patch.title_templates['product']).toEqual({
      default: 'Kupi {name}',
      sr: '{name} – kupi | {store_name}',
    });
    expect(patch.default_meta_description).toEqual({});
    expect(patch.expected_version).toBe(3);
  });

  it('keeps channel robots texts and stored custom URL values (F21.9)', () => {
    const settings = {
      ...SETTINGS,
      robots_txt: { default: 'User-agent: *', pl: 'User-agent: *\nDisallow: /pl' },
      sitemap_config: {
        default: { custom_urls: [{ path: '/stores', priority: 0.4 }] },
        channels: { pl: { enabled: false } },
      },
    };
    const values = valuesOf(settings);
    expect(values.sitemap.custom_urls).toBe('/stores');
    values.robots = '';
    values.sitemap.custom_urls = '/stores\n/about-us';
    values.sitemap.types.page.enabled = false;
    values.sitemap.types.product.priority = '0,9';
    const patch = patchOf(values, settings);
    expect(patch.robots_txt).toEqual({ pl: 'User-agent: *\nDisallow: /pl' });
    expect(patch.sitemap_config.channels).toEqual({ pl: { enabled: false } });
    expect(patch.sitemap_config.default.custom_urls).toEqual([
      { path: '/stores', priority: 0.4 },
      { path: '/about-us' },
    ]);
    expect(patch.sitemap_config.default.entity_types['page']).toMatchObject({ enabled: false });
    expect(patch.sitemap_config.default.entity_types['product']).toMatchObject({ priority: 0.9 });
  });

  it('flags lines that are not robots.txt directives (BR-F21-55)', () => {
    expect(robotsWarnings('User-agent: *\n# note\n\nDisalow /x\nNoindex: /y\nAllow: /')).toEqual([
      4, 5,
    ]);
  });
});

describe('Settings › SEO', () => {
  it('saves where the address of a deleted brand leads (BR-F21-45)', async () => {
    const calls: Call[] = [];
    render('?tab=urls', ['seo:read', 'seo:write'], calls);
    await userEvent.click(await screen.findByLabelText('Deleted brands'));
    await userEvent.click(await screen.findByRole('option', { name: 'Go to the home page' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('SEO settings saved.');
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      deleted_entity_behavior: { product: 'redirect_parent', brand: 'redirect_home' },
    });
  });

  it('saves the default meta description and the verification tag', async () => {
    const calls: Call[] = [];
    render('', ['seo:read', 'seo:write'], calls);
    await userEvent.type(
      await screen.findByLabelText('Default meta description'),
      'Sportska oprema',
    );
    await userEvent.type(screen.getByLabelText('Google'), 'abc123');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('SEO settings saved.');
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.url).toBe('/env/api/seo-settings');
    expect(patch?.body).toMatchObject({
      expected_version: 3,
      default_meta_description: { default: 'Sportska oprema' },
      verification_tags: { google: 'abc123' },
    });
  });

  it('asks before changing published URLs and resends with the confirmation', async () => {
    const calls: Call[] = [];
    render('?tab=urls', ['seo:read', 'seo:write'], calls, (call) =>
      call.method === 'PATCH' &&
      (call.body as { confirm_url_change?: boolean }).confirm_url_change !== true
        ? json(409, {
            errors: [
              {
                code: 'CONFIRMATION_REQUIRED',
                field: 'confirm_url_change',
                message: 'confirm',
                message_key: 'x',
                details: { changed_patterns: ['product'] },
              },
            ],
            request_id: 'r',
            documentation_url: 'd',
          })
        : undefined,
    );
    const product = await screen.findByLabelText('Products');
    await userEvent.clear(product);
    await userEvent.type(product, '/p/{{slug}');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Change product and category URLs?');
    await userEvent.click(screen.getByRole('button', { name: 'Change URLs' }));
    await screen.findByText('SEO settings saved.');
    const sent = calls.filter((call) => call.method === 'PATCH');
    expect(sent).toHaveLength(2);
    expect(sent[1]?.body).toMatchObject({
      confirm_url_change: true,
      url_patterns: { product: '/p/{slug}' },
    });
  });

  it('saves robots.txt and the sitemap switches (F21.9)', async () => {
    const calls: Call[] = [];
    render('?tab=robots', ['seo:read', 'seo:write'], calls);
    const robots = await screen.findByLabelText('robots.txt');
    await userEvent.type(robots, 'User-agent: *{enter}Disalow /x');
    await screen.findByText('Lines 2 are not robots.txt directives; search engines ignore them.');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('SEO settings saved.');
    expect(calls.find((call) => call.method === 'PATCH')?.body).toMatchObject({
      robots_txt: { default: 'User-agent: *\nDisalow /x' },
    });
  });

  it('is read-only without seo:write', async () => {
    render('?tab=structured', ['seo:read'], []);
    expect((await screen.findByLabelText('Name')).matches(':disabled')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });
});
