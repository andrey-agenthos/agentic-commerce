import { templateGet, templateList } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const STAMP = '2026-12-01T10:00:00.000Z';
const PAGE = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};
const BASE = {
  id: 'tpl_1',
  key: 'welcome',
  name: 'Welcome',
  kind: 'message',
  channel: 'email',
  category: 'marketing',
  editor: 'code',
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
    locales: ['bs'],
    published_at: null,
    updated_at: STAMP,
  },
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
};
const LIST = templateList.output.parse({ items: [BASE], page_info: PAGE });
const DETAIL = templateGet.output.parse({
  ...BASE,
  published_version: null,
  draft_version: {
    template_id: 'tpl_1',
    version_number: 1,
    status: 'draft',
    default_locale: 'bs',
    contents: {
      bs: {
        subject: 'Dobro došli, {{ customer.first_name }}',
        body: { type: 'code', html: '<p>Zdravo</p>' },
      },
    },
    required_objects: [],
    variables_used: ['customer.first_name'],
    lint: {
      errors: [
        {
          code: 'missing_unsubscribe',
          locale: 'bs',
          field: 'body',
          message: 'Missing unsubscribe link.',
          message_key: 'automation.template_lint.missing_unsubscribe',
        },
      ],
      warnings: [],
    },
    change_note: null,
    published_at: null,
    published_by: null,
    version: 1,
    created_at: STAMP,
    updated_at: STAMP,
  },
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/templates';

function render(permissions: string[], path = PATH) {
  const sent: { method: string; url: string; body: unknown }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/template')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          url,
          body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
        });
        if (url.endsWith('/preview')) {
          return json(200, {
            locale: 'bs',
            subject: 'Dobro došli, Ana',
            preheader: null,
            html: '<p>Zdravo</p>',
            text: 'Zdravo',
            content: null,
            sms_segments: null,
            size_bytes: 2048,
            warnings: [],
          });
        }
        if (url.endsWith('/publish')) {
          return json(422, {
            errors: [
              {
                code: 'TEMPLATE_MISSING_UNSUBSCRIBE',
                message: 'Marketing emails need an unsubscribe link.',
              },
            ],
          });
        }
        return json(200, DETAIL.draft_version);
      }
      if (url.startsWith('/env/api/template/tpl_1')) return json(200, DETAIL);
      return json(200, LIST);
    },
  });
  return { ...view, sent };
}

describe('message templates (F19 §12.13, F19.9)', () => {
  it('lists templates of the channel tab, read-only without templates:write', async () => {
    render(['templates:read']);
    expect(await screen.findByRole('link', { name: 'Welcome' })).toBeInTheDocument();
    expect(screen.getByText('Unpublished changes')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Layouts & snippets' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New template' })).toBeNull();
  });

  it('opens the editor with lint findings, previews with sample data and shows a publish error', async () => {
    const user = userEvent.setup();
    const { sent } = render(['templates:read', 'templates:write'], `${PATH}/tpl_1`);
    expect(await screen.findByLabelText('Subject')).toHaveValue(
      'Dobro došli, {{ customer.first_name }}',
    );
    const checks = screen.getByRole('region', { name: 'Checks' });
    expect(
      within(checks).getByText(
        'Marketing emails must contain the unsubscribe link (links.unsubscribe_url).',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Render' }));
    expect(await screen.findByText('Subject: Dobro došli, Ana')).toBeInTheDocument();
    expect(screen.getByTitle('Email preview')).toHaveAttribute('sandbox', '');

    await user.click(screen.getByRole('button', { name: 'Publish' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Marketing emails need an unsubscribe link.',
    );
    expect(sent.map((item) => item.url)).toEqual([
      '/env/api/template/tpl_1/preview',
      '/env/api/template/tpl_1/publish',
    ]);
  });

  it('saves the draft with the edited subject', async () => {
    const user = userEvent.setup();
    const { sent } = render(['templates:read', 'templates:write'], `${PATH}/tpl_1`);
    const subject = await screen.findByLabelText('Subject');
    await user.clear(subject);
    await user.type(subject, 'Zdravo');
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => {
      expect(sent.at(-1)?.url).toBe('/env/api/template/tpl_1/draft-save');
    });
    expect(sent.at(-1)?.body).toMatchObject({
      default_locale: 'bs',
      contents: { bs: { subject: 'Zdravo', body: { type: 'code', html: '<p>Zdravo</p>' } } },
    });
    expect(await screen.findByText('Draft saved.')).toBeInTheDocument();
  });
});
