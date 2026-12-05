import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

describe('roles (F02.3, read-only)', () => {
  it('shows the permissions of a role including the ones it implies', async () => {
    renderDashboard('/o/demo/roles');
    expect(await screen.findByRole('heading', { name: 'Order manager' })).toBeInTheDocument();
    expect(screen.getByText('orders:refund')).toBeInTheDocument();
    expect(screen.getByText('orders:read')).toBeInTheDocument();
    expect(screen.queryByText('products:read')).toBeNull();
    expect(screen.getByText('Sensitive')).toBeInTheDocument();
  });

  it('says that a super-access role holds everything', async () => {
    const user = userEvent.setup();
    renderDashboard('/o/demo/roles');
    await user.click(await screen.findByRole('button', { name: 'Owner' }));
    expect(
      await screen.findByText('Holds every permission in every environment.'),
    ).toBeInTheDocument();
    expect(screen.getByText('products:read')).toBeInTheDocument();
  });
});
