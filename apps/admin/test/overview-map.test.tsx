import type { MiniMapProps } from '@xyflow/react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { mapInTheWay, OverviewMap } from '../src/features/automations';

const setCenter = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));

// jsdom has no layout, so the library cannot tell which place was clicked: the stand-in says so.
vi.mock('@xyflow/react', async (original) => ({
  ...(await original<object>()),
  useNodesStore: () => [],
  useViewportStore: () => false,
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

it('steps aside only when every card is on screen and one is under it', () => {
  const map = { width: 132, height: 100 };
  const view = { x: 0, y: 0, zoom: 1, width: 600, height: 400 };
  const card = (x: number, y: number) => ({ x, y, width: 240, height: 56 });
  expect(mapInTheWay([card(0, 0), card(340, 330)], view, map)).toBe(true);
  expect(mapInTheWay([card(0, 0), card(0, 330)], view, map)).toBe(false);
  // Something is off screen: the map is the way there.
  expect(mapInTheWay([card(0, -80), card(340, 330)], view, map)).toBe(false);
});
