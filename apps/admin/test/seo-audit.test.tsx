import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const RUN = {
  id: 'sar_1',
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

const LIST = {
  items: [ISSUE],
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
  total_count: 1,
  total_count_is_estimate: false,
};

function render(permissions: string[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const view = renderDashboard('/demo/webshop/production/marketing/seo/audit', {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/seo-audit')) return undefined;
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        sent.push({
          url,
          method,
          body: init?.body ? (JSON.parse(init.body as string) as unknown) : null,
        });
        if (url.includes('/run')) return json(200, RUN);
        return json(200, { count: 1 });
      }
      if (url.includes('/runs')) return json(200, { items: [RUN] });
      return json(200, LIST);
    },
  });
  return { ...view, sent };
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

  it('hides Run audit without seo:write', async () => {
    render(['seo:read']);
    expect(await screen.findByText('Broken internal link')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Run audit' })).toBeNull();
  });
});
