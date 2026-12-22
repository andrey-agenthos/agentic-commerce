import { templateGet } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const STAMP = '2026-12-01T10:00:00.000Z';
const PATH = '/demo/webshop/production/templates/tpl_1';
const FOOTER = {
  id: 'b1',
  type: 'footer',
  text: [],
  unsubscribe_label: 'Unsubscribe',
  preferences_label: 'Email settings',
} as const;

const DETAIL = templateGet.output.parse({
  id: 'tpl_1',
  key: 'cart',
  name: 'Cart reminder',
  kind: 'message',
  channel: 'email',
  category: 'marketing',
  editor: 'visual',
  layout_template_id: null,
  is_system: false,
  system_key: null,
  description: null,
  folder: null,
  tags: [],
  usage: { journeys: [], broadcasts: [], notifications: [] },
  status: 'active',
  published: null,
  draft: {
    version_number: 1,
    status: 'draft',
    locales: ['en'],
    published_at: null,
    updated_at: STAMP,
  },
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
  published_version: null,
  draft_version: {
    template_id: 'tpl_1',
    version_number: 1,
    status: 'draft',
    default_locale: 'en',
    contents: {
      en: {
        subject: 'Your cart',
        preheader: null,
        body: { type: 'visual', blocks: [FOOTER] },
        text: null,
      },
    },
    required_objects: [],
    variables_used: [],
    lint: { errors: [], warnings: [] },
    change_note: null,
    published_at: null,
    published_by: null,
    version: 1,
    created_at: STAMP,
    updated_at: STAMP,
  },
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function render() {
  const sent: { url: string; body: unknown }[] = [];
  renderDashboard(PATH, {
    permissions: ['templates:read', 'templates:write'],
    handle: (url, init) => {
      if (url.includes('user-preference')) {
        return json({
          values: { 'campaigns.technical_details': false },
          defaults: ['campaigns.technical_details'],
        });
      }
      if (!url.startsWith('/env/api/template')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({ url, body: JSON.parse((init.body as string | undefined) ?? '{}') });
        return json(DETAIL.draft_version);
      }
      return json(DETAIL);
    },
  });
  return { sent };
}

const block = (name: string) => screen.getByRole('listitem', { name });

describe('the email builder (F19 §8.12.2, F19.10 part 1)', () => {
  it('keeps the footer of a marketing email', async () => {
    render();
    const footer = await screen.findByRole('listitem', { name: 'Block 1: Footer' });
    expect(within(footer).queryByRole('button', { name: 'Remove block 1' })).toBeNull();
    expect(within(footer).getByText('Every marketing email needs the footer.')).toBeVisible();
  });

  it('adds a greeting above the footer, asks for a fallback and saves both', async () => {
    const user = userEvent.setup();
    const { sent } = render();
    await user.click(await screen.findByRole('button', { name: 'Add a block' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Text' }));
    const text = block('Block 1: Text');
    expect(within(text).getByRole('textbox', { name: 'Text' })).toHaveValue('Hi [First name]');
    const fallback = within(text).getByRole('textbox', {
      name: /If we do not know the First name, write/,
    });
    expect(fallback).toHaveValue('there');

    // Without a fallback the email cannot be saved (AC-F19-88).
    await user.clear(fallback);
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeDisabled();
    await user.type(fallback, 'friend');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({
      contents: {
        en: {
          subject: 'Your cart',
          body: {
            type: 'visual',
            blocks: [
              {
                type: 'text',
                text: [
                  { type: 'text', value: 'Hi ' },
                  { type: 'detail', detail: 'first_name', fallback: 'friend' },
                ],
              },
              { type: 'footer' },
            ],
          },
        },
      },
    });
  });

  it('adds, orders and removes blocks', async () => {
    const user = userEvent.setup();
    render();
    for (const name of ['Discount code', 'Line']) {
      await user.click(await screen.findByRole('button', { name: 'Add a block' }));
      await user.click(await screen.findByRole('menuitem', { name }));
    }
    expect(block('Block 2: Line')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move block 2 up' }));
    expect(block('Block 1: Line')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove block 1' }));
    expect(block('Block 1: Discount code')).toBeInTheDocument();
  });

  it('switches the preview between computer and phone', async () => {
    const user = userEvent.setup();
    render();
    const phone = await screen.findByRole('button', { name: 'Phone' });
    expect(screen.getByRole('button', { name: 'Computer' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.click(phone);
    expect(phone).toHaveAttribute('aria-pressed', 'true');
  });
});
