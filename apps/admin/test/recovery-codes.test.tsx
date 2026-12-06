import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { QueryClient } from '@tanstack/react-query';
import { RecoveryCodesDialog } from '../src/features/account';

const CODES = ['aaaaa-11111', 'bbbbb-22222', 'ccccc-33333'];

function renderDialog(onClose = vi.fn()) {
  render(
    <Providers queryClient={new QueryClient()}>
      <RecoveryCodesDialog codes={CODES} onClose={onClose} />
    </Providers>,
  );
  return onClose;
}

describe('recovery codes dialog', () => {
  it('shows every code and cannot be finished before the user says they saved them', async () => {
    const user = userEvent.setup();
    const onClose = renderDialog();
    for (const code of CODES) expect(screen.getByText(code)).toBeInTheDocument();

    const done = screen.getByRole('button', { name: 'Done' });
    expect(done).toBeDisabled();
    // Escape and the close button do nothing yet.
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('checkbox', { name: "I've saved these codes" }));
    expect(done).toBeEnabled();
    await user.click(done);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('copies all codes, one per line', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderDialog();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(CODES.join('\n'));
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});
