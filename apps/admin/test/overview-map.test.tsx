import type { MiniMapProps } from '@xyflow/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { OverviewMap } from '../src/features/automations';

const setCenter = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

// jsdom has no layout, so the library cannot tell which place was clicked: the stand-in says so.
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<object>()),
  useReactFlow: () => ({ getZoom: () => 0.7, setCenter }),
  MiniMap: ({ onClick }: MiniMapProps) => (
    <button
      type="button"
      onClick={(event) => {
        onClick?.(event, { x: 120, y: 480 });
      }}
    >
      map
    </button>
  ),
}));

it('goes to the place clicked in the overview, without changing the zoom', async () => {
  render(<OverviewMap />);
  await userEvent.click(screen.getByRole('button', { name: 'map' }));
  expect(setCenter).toHaveBeenCalledExactlyOnceWith(120, 480, { zoom: 0.7, duration: 200 });
});
