import {
  HOME_GRID_COLUMNS,
  HOME_WIDGETS,
  widgetsOverlap,
  type DashboardLayout,
  type HomeWidgetKey,
} from '@commerce/contracts';

export type LayoutWidget = DashboardLayout['widgets'][number];
type Box = Pick<LayoutWidget, 'x' | 'y' | 'w' | 'h'>;

const byPlace = (a: Box, b: Box) => a.y - b.y || a.x - b.x;
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Moves every widget up as far as it goes, in reading order. */
export function compact(widgets: readonly LayoutWidget[]): LayoutWidget[] {
  const settled: LayoutWidget[] = [];
  for (const widget of [...widgets].sort(byPlace)) {
    settled.push({ ...widget, y: firstFreeRow(widget, settled) });
  }
  return settled;
}

function firstFreeRow(box: Box, taken: readonly Box[]): number {
  let y = 0;
  while (taken.some((other) => widgetsOverlap({ ...box, y }, other))) y += 1;
  return y;
}

/** The size and column the catalog and the grid allow. */
function fitted(widget: LayoutWidget, box: Box): LayoutWidget {
  const { min, max } = HOME_WIDGETS[widget.widget_key];
  const w = clamp(box.w, min.w, Math.min(max.w, HOME_GRID_COLUMNS));
  return {
    ...widget,
    w,
    h: clamp(box.h, min.h, max.h),
    x: clamp(box.x, 0, HOME_GRID_COLUMNS - w),
    y: Math.max(box.y, 0),
  };
}

/** Puts one widget at a place; the others make room and then close the gaps. */
export function place(
  widgets: readonly LayoutWidget[],
  id: string,
  change: Partial<Box>,
): LayoutWidget[] {
  const widget = widgets.find((item) => item.instance_id === id);
  if (!widget) return [...widgets];
  const target = fitted(widget, { ...widget, ...change });
  const settled: LayoutWidget[] = [target];
  for (const other of widgets.filter((item) => item !== widget).sort(byPlace)) {
    settled.push({ ...other, y: firstFreeRow(other, settled) });
  }
  return compact(settled);
}

const signature = (widgets: readonly LayoutWidget[]) =>
  widgets
    .map(({ instance_id, x, y, w, h }) => [instance_id, x, y, w, h].join(':'))
    .sort()
    .join('|');

/**
 * One key press (AC-F25-23). Down and up go on until the widget changes place with its neighbour:
 * a single row further it would only fall back.
 */
export function nudge(
  widgets: readonly LayoutWidget[],
  id: string,
  step: { x: number; y: number },
): LayoutWidget[] {
  const widget = widgets.find((item) => item.instance_id === id);
  if (!widget) return [...widgets];
  const rows = Math.max(...widgets.map((item) => item.y + item.h));
  for (let distance = 1; distance <= Math.max(rows, 1); distance += 1) {
    const next = place(widgets, id, {
      x: widget.x + step.x * distance,
      y: widget.y + step.y * distance,
    });
    const moved = next.find((item) => item.instance_id === id);
    const further =
      moved !== undefined &&
      Math.sign(moved.x - widget.x) === step.x &&
      Math.sign(moved.y - widget.y) === step.y;
    if (further && signature(next) !== signature(widgets)) return next;
  }
  return [...widgets];
}

/** A new widget in the first place where it fits. */
export function add(widgets: readonly LayoutWidget[], key: HomeWidgetKey): LayoutWidget[] {
  const { size, config } = HOME_WIDGETS[key];
  const taken = new Set(widgets.map((widget) => widget.instance_id));
  let number = widgets.length + 1;
  while (taken.has(`w${String(number)}`)) number += 1;
  const places = Array.from({ length: HOME_GRID_COLUMNS - size.w + 1 }, (_, x) => ({
    ...size,
    x,
    y: firstFreeRow({ ...size, x, y: 0 }, widgets),
  })).sort(byPlace);
  const box = places[0] ?? { ...size, x: 0, y: 0 };
  return compact([
    ...widgets,
    {
      instance_id: `w${String(number)}`,
      widget_key: key,
      ...box,
      config: config.parse({}),
      visible: true,
    },
  ]);
}

/** What is saved: the widgets on screen, and under them those the viewer may not see (BR-F25-31). */
export function withHidden(
  shown: readonly LayoutWidget[],
  hidden: readonly LayoutWidget[],
): Omit<LayoutWidget, 'visible'>[] {
  const all = compact(shown);
  for (const widget of hidden) {
    const bottom = Math.max(0, ...all.map((item) => item.y + item.h));
    all.push({ ...widget, y: bottom });
  }
  return all.map(({ instance_id, widget_key, x, y, w, h, config }) => ({
    instance_id,
    widget_key,
    x,
    y,
    w,
    h,
    config,
  }));
}
