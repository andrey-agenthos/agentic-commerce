import type { Attribute } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { attribute } from './attribute-fixture';
import { contextFor, renderDashboard } from './dashboard-fixture';

/** F21.12: attribute values in the page editor (§12.4) and the attributes of a model (§12.2). */

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const list = (items: unknown[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: items.length,
  total_count_is_estimate: false,
});
const DATES = {
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const STREET = attribute({
  id: 'atr_street',
  attribute_type: 'page_type',
  input_type: 'plain_text',
  name: 'Street',
  slug: 'street',
  value_required: true,
});
const TIME = attribute({
  id: 'atr_time',
  attribute_type: 'page_type',
  input_type: 'numeric',
  name: 'Reading time',
  slug: 'reading-time',
});
const PHONE = attribute({
  id: 'atr_phone',
  attribute_type: 'page_type',
  input_type: 'plain_text',
  name: 'Phone',
  slug: 'phone',
});

const assigned = (attribute_id: string, sort: number) => ({
  attribute_id,
  attribute_group_id: null,
  sort,
  is_required: null,
  is_filterable: false,
  is_list_column: false,
});
const TYPE = {
  id: 'ptp_1',
  name: 'Store location',
  slug: 'store-location',
  description: null,
  icon: null,
  is_routable: true,
  url_prefix: 'stores',
  url_prefix_translations: {},
  has_content: true,
  allowed_blocks: null,
  is_hierarchical: false,
  nested_urls: false,
  structured_data_type: 'store',
  default_sort: 'sort_asc',
  include_in_sitemap: true,
  sitemap_priority: null,
  sitemap_changefreq: null,
  template_hint: null,
  role_attribute_map: { address_street: 'atr_street' },
  attributes: [assigned('atr_street', 0), assigned('atr_time', 1)],
  sort: 0,
  page_count: 1,
  metadata: {},
  version: 4,
  ...DATES,
};
const summary = ({ id, slug, name, input_type, value_required }: Attribute) => ({
  id,
  slug,
  name,
  input_type,
  unit: null,
  help_text: null,
  group: null,
  is_variant_selection: false,
  selection_display: null,
  required: value_required,
});
const PAGE = {
  id: 'pag_1',
  page_type: { id: 'ptp_1', slug: 'store-location', name: 'Store location' },
  title: 'Sarajevo',
  slug: 'sarajevo',
  path: '/stores/sarajevo',
  content: null,
  excerpt: null,
  word_count: 0,
  status: 'draft',
  state: 'draft',
  published_at: null,
  unpublish_at: null,
  first_published_at: null,
  channel_visibility: 'all',
  channel_ids: [],
  parent_page_id: null,
  sort: 0,
  template: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: {},
  },
  external_reference: null,
  attributes: [
    {
      attribute: summary(STREET),
      values: [
        { id: 'atv_1', slug: null, name: 'Titova 1', is_archived: false, plain_text: 'Titova 1' },
      ],
      display_value: 'Titova 1',
    },
  ],
  translations: [],
  warnings: [],
  metadata: {},
  private_metadata: {},
  version: 2,
  deleted_at: null,
  ...DATES,
};

type Sent = { url: string; method: string; body: unknown };

function render(
  path: string,
  permissions: string[],
  answer: (call: Sent) => Response | undefined = () => undefined,
  page: unknown = PAGE,
) {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      if (url.startsWith('/env/api/dashboard/context')) {
        return json(200, { ...contextFor('env_prod', permissions), content_locales: ['en', 'sr'] });
      }
      if (!/^\/env\/api\/(page|attribute)/.test(url)) return undefined;
      if (method !== 'GET') {
        const call: Sent = {
          url,
          method,
          body: init?.body ? (JSON.parse(init.body as string) as unknown) : null,
        };
        sent.push(call);
        return answer(call) ?? json(200, url.startsWith('/env/api/page-type') ? TYPE : PAGE);
      }
      if (url.startsWith('/env/api/attribute-group')) return json(200, list([]));
      if (url.startsWith('/env/api/attribute')) return json(200, list([STREET, TIME, PHONE]));
      if (/\/page-type\/ptp_1/.test(url)) return json(200, TYPE);
      if (url.startsWith('/env/api/page-type')) return json(200, list([TYPE]));
      if (/\/page\/pag_1/.test(url)) return json(200, page);
      return json(200, list([PAGE]));
    },
  });
  return { ...view, sent };
}

const failure = (status: number, error: Record<string, unknown>) =>
  json(status, {
    errors: [{ message: 'A value is required.', message_key: 'errors.X', ...error }],
    request_id: 'req_1',
  });

const BASE = '/demo/webshop/production';
const EDIT = ['pages:read', 'pages:write', 'pages:publish', 'page_types:read', 'attributes:read'];
const MODEL = ['page_types:read', 'page_types:write', 'attributes:read', 'attributes:write'];

describe('attribute values in the page editor (F21.12)', () => {
  it('shows the held values and saves only what changed', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/pages/pag_1`, EDIT);
    const street = await screen.findByLabelText<HTMLInputElement>('Street');
    expect(street.value).toBe('Titova 1');
    await user.clear(street);
    await user.type(street, 'Titova 2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent[0]).toMatchObject({ method: 'PATCH', body: { expected_version: 2 } });
    });
    expect((sent[0]?.body as { attributes: unknown }).attributes).toEqual([
      { attribute: 'atr_street', plain_text: 'Titova 2' },
    ]);
  });

  it('sends no attributes when none changed', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/pages/pag_1`, EDIT);
    await screen.findByLabelText('Street');
    await user.type(screen.getByLabelText('Title'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).not.toHaveProperty('attributes');
  });

  it('marks the attribute that stops publishing (AC-F21-02)', async () => {
    const user = userEvent.setup();
    render(`${BASE}/pages/pag_1`, EDIT, ({ url }) =>
      url.includes('/publish')
        ? failure(422, { code: 'REQUIRED', field: 'attributes.reading-time' })
        : undefined,
    );
    await screen.findByLabelText('Reading time');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Fix the marked attributes first.')).toBeTruthy();
    const row = screen.getByTestId('attribute-row-reading-time');
    expect(within(row).getByRole('alert').textContent).toBe('A value is required.');
  });

  it('says so when the attributes cannot be read', async () => {
    render(`${BASE}/pages/pag_1`, ['pages:read', 'pages:write', 'page_types:read']);
    expect(await screen.findByText(/attributes of this content model could not be/)).toBeTruthy();
    expect(screen.queryByLabelText('Street')).toBeNull();
  });

  it('edits the attributes of the model over the page, unsaved input kept (BR-F25-56)', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/pages/pag_1`, [...EDIT, 'page_types:write']);
    await user.type(await screen.findByLabelText('Title'), ' centar');
    await user.click(await screen.findByRole('button', { name: 'Edit attributes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Attributes of Store location' });
    await user.click(within(dialog).getByRole('switch', { name: /Reading time/ }));
    await waitFor(() => {
      expect(sent[0]).toMatchObject({
        url: '/env/api/page-type/ptp_1/assign-attributes',
        body: { items: [{ attribute_id: 'atr_time', is_filterable: true }] },
      });
    });
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Sarajevo centar');
  });
});

describe('attributes of a content model (F21 §12.2)', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: '2 attributes' }));
    return screen.findByRole('dialog', { name: 'Attributes of Store location' });
  };

  it('assigns an attribute of the list', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/page-types?item=ptp_1`, MODEL);
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('combobox', { name: 'Add an attribute' }));
    await user.click(await screen.findByRole('option', { name: /Phone/ }));
    await waitFor(() => {
      expect(sent[0]?.body).toEqual({ items: [{ attribute_id: 'atr_phone' }] });
    });
  });

  it('creates an attribute for pages and adds it', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/page-types?item=ptp_1`, MODEL, ({ url }) =>
      url === '/env/api/attribute' ? json(201, { ...PHONE, id: 'atr_new' }) : undefined,
    );
    const dialog = await open(user);
    await user.type(within(dialog).getByRole('combobox', { name: 'Add an attribute' }), 'Parking');
    await user.click(await screen.findByRole('option', { name: /Create “Parking”/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Create and add' }));
    await waitFor(() => {
      expect(sent.map((call) => call.body)).toEqual([
        { attribute_type: 'page_type', input_type: 'plain_text', name: 'Parking' },
        { items: [{ attribute_id: 'atr_new' }] },
      ]);
    });
  });

  it('reorders the attributes', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/page-types?item=ptp_1`, MODEL);
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Move Street down' }));
    await waitFor(() => {
      expect(sent[0]?.body).toEqual({
        moves: [
          { attribute_id: 'atr_time', sort: 0 },
          { attribute_id: 'atr_street', sort: 1 },
        ],
      });
    });
  });

  it('asks before the values of pages are deleted (BR-F21-02)', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/page-types?item=ptp_1`, MODEL, ({ body }) =>
      (body as { confirm_value_loss?: boolean }).confirm_value_loss === true
        ? undefined
        : failure(409, { code: 'CONFIRMATION_REQUIRED', details: { affected_pages: 3 } }),
    );
    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Remove Street' }));
    expect(await screen.findByText(/3 pages have a value for it/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove and delete values' }));
    await waitFor(() => {
      expect(sent[1]?.body).toEqual({ attribute_ids: ['atr_street'], confirm_value_loss: true });
    });
  });

  it('changes nothing without page_types:write', async () => {
    const user = userEvent.setup();
    render(`${BASE}/page-types?item=ptp_1`, ['page_types:read', 'attributes:read']);
    const dialog = await open(user);
    expect(within(dialog).queryByRole('combobox', { name: 'Add an attribute' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Remove Street' })).toBeNull();
  });
});

describe('translation mode of the page editor (F21 §12.4)', () => {
  const TRANSLATE = [...EDIT, 'translations:write'];
  const translated = (extra: Record<string, unknown>) => ({
    ...PAGE,
    excerpt: 'Our shop in Sarajevo',
    translations: [
      {
        locale: 'sr',
        title: 'Sarajevo centar',
        slug: null,
        content: null,
        excerpt: null,
        seo_title: null,
        seo_description: null,
        attributes: [],
        status: 'published',
        translated_by: 'human',
        is_outdated: false,
        updated_at: '2026-01-02T00:00:00.000Z',
        ...extra,
      },
    ],
  });
  const form = () => screen.findByRole('form', { name: /^Translation: / });

  it('saves a translation as a draft, an empty field as null', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/pages/pag_1?locale=sr`, TRANSLATE, undefined, translated({}));
    const target = await form();
    expect(within(target).getByLabelText<HTMLInputElement>('Title').value).toBe('Sarajevo centar');
    // Next to the excerpt of the original.
    const source = within(target).getByText('Our shop in Sarajevo').parentElement as HTMLElement;
    await user.click(within(source).getByRole('button', { name: 'Copy the original' }));
    await user.click(within(target).getByRole('button', { name: 'Save as draft' }));
    await waitFor(() => {
      expect(sent[0]).toMatchObject({
        url: '/env/api/page/pag_1/translate',
        body: {
          locale: 'sr',
          title: 'Sarajevo centar',
          slug: null,
          excerpt: 'Our shop in Sarajevo',
          seo_title: null,
          status: 'draft',
        },
      });
    });
  });

  it('tells when the original changed after the translation', async () => {
    render(
      `${BASE}/pages/pag_1?locale=sr`,
      TRANSLATE,
      undefined,
      translated({ is_outdated: true }),
    );
    expect(await within(await form()).findByText(/original changed after/)).toBeTruthy();
  });

  it('translates the texts of attributes next to the original', async () => {
    const user = userEvent.setup();
    const { sent } = render(
      `${BASE}/pages/pag_1?locale=sr`,
      TRANSLATE,
      undefined,
      translated({
        attributes: [
          {
            attribute_id: 'atr_street',
            plain_text: 'Титова 1',
            rich_text: null,
            is_outdated: false,
          },
        ],
      }),
    );
    const target = await form();
    const street = await within(target).findByLabelText<HTMLInputElement>('Street');
    expect(street.value).toBe('Титова 1');
    expect(within(target).getByText('Titova 1')).toBeTruthy();
    // A number is the same in every language.
    expect(within(target).queryByLabelText('Reading time')).toBeNull();
    await user.clear(street);
    await user.type(street, 'Титова 2');
    await user.click(within(target).getByRole('button', { name: 'Save and publish' }));
    await waitFor(() => {
      expect(sent[0]?.body).toMatchObject({
        attributes: [{ attribute: 'atr_street', plain_text: 'Титова 2' }],
        status: 'published',
      });
    });
  });

  it('only shows the translation without translations:write', async () => {
    render(`${BASE}/pages/pag_1?locale=sr`, EDIT, undefined, translated({}));
    const target = await form();
    expect(within(target).queryByRole('button', { name: 'Save and publish' })).toBeNull();
    expect(within(target).getByLabelText<HTMLInputElement>('Title').disabled).toBe(true);
  });
});

describe('visibility of a page (F21 §12.4)', () => {
  it('sends the settings that changed, and publishes on the saved date', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/pages/pag_1`, EDIT, undefined, {
      ...PAGE,
      published_at: '2099-01-31T09:00:00.000Z',
    });
    await user.type(await screen.findByLabelText('Canonical URL'), 'https://example.com/a');
    await user.click(screen.getByRole('checkbox', { name: 'Visible in all channels' }));
    const channels = screen.getByRole('group', { name: 'Channels' });
    const [first] = within(channels).getAllByRole('checkbox');
    await user.click(first as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(sent[0]?.body).toMatchObject({
        canonical_url: 'https://example.com/a',
        channel_visibility: 'selected',
        channel_ids: [contextFor('env_prod', []).channels[0]?.id],
      });
    });
    expect(sent[0]?.body).not.toHaveProperty('published_at');
    expect(sent[0]?.body).not.toHaveProperty('parent_page_id');
    await user.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(sent[1]).toMatchObject({
        url: '/env/api/page/pag_1/publish',
        body: { published_at: '2099-01-31T09:00:00.000Z' },
      });
    });
  });
});
