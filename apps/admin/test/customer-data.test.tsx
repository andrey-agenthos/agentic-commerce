import { attributeDefinitionList, eventDefinitionList } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const STAMP = '2026-12-01T10:00:00.000Z';
const ATTRIBUTES = attributeDefinitionList.output.parse({
  items: [
    {
      key: 'tags',
      label: 'Tags',
      description: null,
      data_type: 'string_list',
      enum_options: null,
      is_pii: false,
      is_writable_from_storefront: false,
      is_writable_by_customer: false,
      status: 'active',
      default_value: null,
      usage_count: 3,
      is_type_locked: true,
      sort: 0,
      version: 1,
      created_at: STAMP,
      updated_at: STAMP,
    },
    {
      key: 'skin_type',
      label: 'Skin type',
      description: null,
      data_type: 'enum',
      enum_options: [{ value: 'oily', label: 'Oily' }],
      is_pii: false,
      is_writable_from_storefront: true,
      is_writable_by_customer: false,
      status: 'inferred',
      default_value: null,
      usage_count: 0,
      is_type_locked: false,
      sort: 1,
      version: 2,
      created_at: STAMP,
      updated_at: STAMP,
    },
  ],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
});
const EVENTS = eventDefinitionList.output.parse({
  items: [
    {
      id: 'evd_1',
      name: 'quiz_completed',
      kind: 'custom',
      display_name: 'Quiz completed',
      description: null,
      status: 'active',
      is_system: false,
      properties_schema: {
        properties: { score: { type: 'number', required: true } },
        additional_properties: false,
      },
      enforcement: 'reject',
      allowed_sources: ['storefront', 'server'],
      first_seen_at: null,
      last_seen_at: null,
      volume_30d: 0,
      version: 1,
      created_at: STAMP,
      updated_at: STAMP,
    },
  ],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/customer-data';

function render(permissions: string[], path = PATH) {
  const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (
        !url.startsWith('/env/api/attribute-definition') &&
        !url.startsWith('/env/api/event-definition')
      ) {
        return undefined;
      }
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          url,
          body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        return json(200, url.includes('event') ? EVENTS.items[0] : ATTRIBUTES.items[0]);
      }
      return json(200, url.includes('event') ? EVENTS : ATTRIBUTES);
    },
  });
  return { ...view, sent };
}

describe('customer data settings (F19 §12.19)', () => {
  it('lists attributes with the inferred banner, read-only without automations:write', async () => {
    render(['automations:read']);
    expect(await screen.findByText('skin_type')).toBeInTheDocument();
    expect(screen.getByText('Review 1 new attribute')).toBeInTheDocument();
    const row = screen.getByText('skin_type').closest('tr') as HTMLElement;
    expect(within(row).getByText('Inferred')).toBeInTheDocument();
    expect(within(row).getByText('Storefront')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New attribute' })).toBeNull();
  });

  it('creates an enum attribute and approves an inferred one', async () => {
    const user = userEvent.setup();
    const { sent } = render(['automations:read', 'automations:write']);
    await screen.findByText('skin_type');
    await user.click(screen.getByRole('button', { name: 'New attribute' }));
    await user.type(screen.getByLabelText(/^Key/), 'hair_type');
    await user.type(screen.getByLabelText('Label'), 'Hair type');
    await user.click(screen.getByRole('combobox', { name: 'Type' }));
    await user.click(await screen.findByRole('option', { name: 'Choice' }));
    await user.type(screen.getByLabelText(/^Choices/), 'curly: Curly{enter}straight');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'New attribute' });
    const created = sent.find(
      (call) => call.method === 'POST' && call.url.endsWith('/attribute-definition'),
    );
    expect(created?.body).toMatchObject({
      key: 'hair_type',
      label: 'Hair type',
      data_type: 'enum',
      enum_options: [
        { value: 'curly', label: 'Curly' },
        { value: 'straight', label: 'straight' },
      ],
    });

    const row = screen.getByText('skin_type').closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Approve' }));
    await screen.findByText('skin_type');
    expect(sent.at(-1)).toMatchObject({
      method: 'PATCH',
      url: expect.stringContaining('/attribute-definition/skin_type') as unknown,
      body: { status: 'active' },
    });
  });

  it('lists events, shows the property schema and blocks an event', async () => {
    const user = userEvent.setup();
    const { sent } = render(['automations:read', 'automations:write'], `${PATH}?tab=events`);
    expect(await screen.findByText('quiz_completed')).toBeInTheDocument();
    const row = screen.getByText('quiz_completed').closest('tr') as HTMLElement;
    expect(within(row).getByText('Reject')).toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Properties' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('score')).toBeInTheDocument();
    expect(within(dialog).getByText('Only these properties are accepted.')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await user.click(within(row).getByRole('button', { name: 'Block' }));
    await screen.findByText('quiz_completed');
    expect(sent.at(-1)?.url).toContain('/event-definition/evd_1/block');
  });
});
