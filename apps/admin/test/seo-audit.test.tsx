import { SAMPLE_SEO_SETTINGS } from '@commerce/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextFor, renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const RUN = {
  id: 'sar_1',
  scope: null,
  trigger: 'manual',
  status: 'completed',
  summary: {
    error: 1,
    warning: 2,
    info: 5,
    by_code: { BROKEN_INTERNAL_LINK: 1 },
    new: 3,
    resolved: 0,
    entities_checked: 40,
    score: 91,
  },
  started_at: '2026-12-01T03:00:00.000Z',
  finished_at: '2026-12-01T03:00:05.000Z',
  created_at: '2026-12-01T03:00:00.000Z',
  error_message: null,
};

const ISSUE = {
  id: 'sai_1',
  code: 'BROKEN_INTERNAL_LINK',
  severity: 'error',
  entity: { type: 'page', id: 'pag_1', label: 'Shipping' },
  channel_id: null,
  locale: null,
  details: { link: 'entity:page/pag_2', block_id: 'b1' },
  status: 'open',
  ignored_reason: null,
  first_seen_at: '2026-12-01T03:00:00.000Z',
  last_seen_at: '2026-12-01T03:00:05.000Z',
  resolved_at: null,
};

const SETTINGS = {
  ...SAMPLE_SEO_SETTINGS,
  audit_config: { thresholds: { title_max: 65 }, disabled_checks: ['THIN_CONTENT'] },
  version: 3,
};

const LIST = {
  items: [
    ISSUE,
    {
      ...ISSUE,
      id: 'sai_2',
      code: 'MISSING_TRANSLATION',
      severity: 'info',
      entity: { type: 'product', id: 'prd_1', label: 'Whey' },
      locale: 'de',
      details: { fields: ['name'] },
    },
    {
      ...ISSUE,
      id: 'sai_3',
      code: 'MENU_ITEM_UNPUBLISHED_TARGET',
      severity: 'warning',
      entity: { type: 'menu_item', id: 'mni_1', label: 'Sale' },
      channel_id: contextFor('env_prod', []).channels[0]?.id,
      details: { menu: 'mnu_1', target: 'entity:page/pag_9' },
    },
  ],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 3,
  total_count_is_estimate: false,
};

function render(permissions: string[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const listed: string[] = [];
  const view = renderDashboard('/demo/webshop/production/marketing/seo/audit', {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      if (url.startsWith('/env/api/seo-settings')) {
        const body = init?.body ? (JSON.parse(init.body as string) as object) : {};
        if (method === 'PATCH') sent.push({ url, method, body });
        return json(200, { ...SETTINGS, ...body });
      }
      if (!url.startsWith('/env/api/seo-audit')) return undefined;
      if (url.includes('/export')) {
        sent.push({ url, method, body: null });
        return json(200, {
          filename: 'seo-audit.csv',
          content_type: 'text/csv',
          rows: 1,
          content: 'code\n',
        });
      }
      if (method !== 'GET') {
        sent.push({
          url,
          method,
          body: init?.body ? (JSON.parse(init.body as string) as unknown) : null,
        });
        if (url.includes('/run')) return json(200, RUN);
        return json(200, { count: 1 });
      }
      if (url.includes('/runs')) {
        return json(200, {
          items: [
            {
              ...RUN,
              id: 'sar_2',
              scope: { entity_types: ['brand'] },
              summary: { ...RUN.summary, score: 12 },
            },
            RUN,
          ],
        });
      }
      if (url.includes('group_by=code')) {
        return json(200, {
          ...LIST,
          items: [],
          groups: [{ code: 'BROKEN_INTERNAL_LINK', severity: 'error', count: 7 }],
        });
      }
      listed.push(url);
      return json(200, LIST);
    },
  });
  return { ...view, sent, listed };
}

describe('SEO audit (F21.10)', () => {
  it('shows the score and the issues, and runs the audit', async () => {
    const user = userEvent.setup();
    const view = render(['seo:read', 'seo:write']);
    expect(await screen.findByText('Broken internal link')).toBeTruthy();
    expect(screen.getByText('Shipping')).toBeTruthy();
    expect(await screen.findByText('91')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Run audit' }));
    await waitFor(() => {
      expect(view.sent.some((call) => call.url.includes('/seo-audit/run'))).toBe(true);
    });
  });

  it('filters by a kind of issue from its count', async () => {
    const user = userEvent.setup();
    const { listed } = render(['seo:read']);
    const counts = within(await screen.findByRole('list', { name: 'Open issues by type' }));
    await user.click(counts.getByRole('button', { name: /Broken internal link/ }));
    await waitFor(() => {
      expect(decodeURIComponent(listed.at(-1) ?? '')).toContain('BROKEN_INTERNAL_LINK');
    });
  });

  it('checks a part of the store', async () => {
    const user = userEvent.setup();
    const { sent } = render(['seo:read', 'seo:write']);
    await user.click(await screen.findByRole('button', { name: 'Check a part' }));
    const dialog = within(await screen.findByRole('dialog'));
    const run = dialog.getByRole<HTMLButtonElement>('button', { name: 'Check' });
    expect(run.disabled).toBe(true);
    await user.click(dialog.getByRole('checkbox', { name: 'Brand' }));
    await user.click(run);
    await waitFor(() => {
      expect(sent[0]?.body).toEqual({ scope: { entity_types: ['brand'] } });
    });
  });

  it('hides Run audit without seo:write', async () => {
    render(['seo:read']);
    expect(await screen.findByText('Broken internal link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run audit' })).toBeNull();
  });

  it('names the language or channel of an issue', async () => {
    render(['seo:read']);
    const translation = (await screen.findByText('Translation missing')).closest('tr');
    expect(within(translation as HTMLElement).getByText('German')).toBeTruthy();
    const menu = screen.getByText('Menu item leads to an unpublished item').closest('tr');
    expect(within(menu as HTMLElement).getByText('Poland')).toBeTruthy();
  });

  it('exports the issues with exports:run', async () => {
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:audit');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
    const { sent } = render(['seo:read', 'exports:run']);
    await user.click(await screen.findByRole('button', { name: 'Export' }));
    await screen.findByText('1 issue exported');
    expect(sent[0]?.url).toContain('/seo-audit/export');
  });

  it('changes the nightly run and the checks, and keeps the limits (§8.9.1)', async () => {
    const user = userEvent.setup();
    const { sent } = render(['seo:read', 'seo:write']);
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('combobox', { name: 'Time' }));
    await user.click(await screen.findByRole('option', { name: '05:00' }));
    await user.click(dialog.getByRole('checkbox', { name: 'Thin content' }));
    await user.click(dialog.getByRole('checkbox', { name: 'Unused redirect' }));
    await user.click(dialog.getByRole('button', { name: 'Save' }));
    await screen.findByText('Audit settings saved.');
    expect(sent[0]?.body).toEqual({
      expected_version: 3,
      audit_config: {
        thresholds: { title_max: 65 },
        schedule: { enabled: true, time: '05:00' },
        disabled_checks: ['REDIRECT_UNUSED'],
      },
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
