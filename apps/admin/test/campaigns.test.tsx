import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const PATH = '/demo/webshop/production/campaigns';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

function render(path = PATH) {
  const saved: unknown[] = [];
  const view = renderDashboard(path, {
    permissions: ['automations:read', 'messages:read', 'segments:read'],
    handle: (url, init) => {
      if (!url.includes('user-preference')) return undefined;
      if (init?.method && init.method !== 'GET') {
        saved.push(JSON.parse(init.body as string));
        return json({ values: { 'campaigns.technical_details': true }, defaults: [] });
      }
      return json({
        values: { 'campaigns.technical_details': false },
        defaults: ['campaigns.technical_details'],
      });
    },
  });
  return { ...view, saved };
}

describe('the Campaigns area (F19 §12.0, F19.34)', () => {
  it('has its pages as tabs in plain words', async () => {
    render();
    expect(await screen.findByRole('heading', { name: 'Campaigns' })).toBeInTheDocument();
    const tabs = await screen.findByRole('tablist', { name: 'Pages of this area' });
    expect(
      within(tabs)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['Automations', 'One-time emails', 'Audiences', 'Sent messages', 'Email delivery']);
  });

  it('keeps technical details off until the person turns them on', async () => {
    const user = userEvent.setup();
    const { saved } = render();
    const toggle = await screen.findByRole('switch', { name: 'Show technical details' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => {
      expect(toggle).toBeChecked();
    });
    expect(saved).toEqual([{ items: [{ key: 'campaigns.technical_details', value: true }] }]);
  });

  it('sends the old Segments address to the Audiences tab', async () => {
    render('/demo/webshop/production/segments');
    expect(await screen.findByRole('tab', { name: 'Audiences', selected: true })).toBeVisible();
  });
});
