import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

describe('organization switcher (F02 12.2)', () => {
  it('lists the organizations of the user and offers to create another', async () => {
    const user = userEvent.setup();
    renderDashboard('/o/demo');
    await user.click(await screen.findByRole('button', { name: 'Switch organization' }));
    expect(await screen.findByRole('menuitem', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Create organization' })).toBeInTheDocument();
  });

  it('opens the create form from the switcher', async () => {
    const user = userEvent.setup();
    const { router } = renderDashboard('/o/demo');
    await user.click(await screen.findByRole('button', { name: 'Switch organization' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Create organization' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/onboarding/organization');
    });
  });
});

describe('create organization (F02 12.1)', () => {
  it('creates the organization and opens its dashboard', async () => {
    const user = userEvent.setup();
    const { router, urls } = renderDashboard('/onboarding/organization');
    await user.type(await screen.findByLabelText('Organization name'), 'Fresh');
    await user.click(screen.getByRole('button', { name: 'Create organization' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/o/fresh');
    });
    expect(urls).toContain('/org/api/organization');
  });
});
