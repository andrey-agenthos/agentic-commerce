// F25 §8.7.1: the widgets of the dashboard home. A module that brings a widget adds it here and in
// `apps/admin/src/features/home`; the data comes from the module's own operations.
import { z } from 'zod';

export const HOME_GRID_COLUMNS = 12;
export const HOME_MAX_WIDGETS = 40;
export const HOME_LAYOUT_KEYS = ['home'] as const;

export const HOME_QUICK_ACTIONS = [
  'create_product',
  'create_draft_order',
  'create_promotion',
  'create_customer',
  'adjust_stock',
] as const;
export type HomeQuickAction = (typeof HOME_QUICK_ACTIONS)[number];

type Size = { w: number; h: number };
type WidgetDefinition = {
  /** All of them are needed to see the widget (BR-F25-31). */
  permissions: readonly string[];
  min: Size;
  max: Size;
  /** The size a widget is added with. */
  size: Size;
  config: z.ZodObject;
};

const COUNT = { min: { w: 3, h: 2 }, max: { w: 6, h: 4 }, size: { w: 4, h: 2 } };
const LIST = { min: { w: 4, h: 3 }, max: { w: 12, h: 6 }, size: { w: 4, h: 4 } };
const None = z.strictObject({});

export const HOME_WIDGETS = {
  orders_to_fulfill: {
    ...COUNT,
    permissions: ['orders:read'],
    /** Only orders placed at least this long ago. */
    config: z.strictObject({ older_than_hours: z.number().int().min(0).max(720).default(0) }),
  },
  orders_to_capture: {
    ...COUNT,
    permissions: ['orders:read', 'payments:read'],
    config: None,
  },
  returns_to_process: { ...COUNT, permissions: ['returns:read'], config: None },
  delivery_exceptions: { ...COUNT, permissions: ['orders:read'], config: None },
  low_stock: {
    ...LIST,
    permissions: ['inventory:read'],
    config: z.strictObject({ limit: z.number().int().min(3).max(20).default(10) }),
  },
  incoming_transfers: { ...LIST, permissions: ['inventory:read'], config: None },
  open_stocktakes: { ...LIST, permissions: ['inventory:read'], config: None },
  abandoned_checkouts: {
    ...LIST,
    max: { w: 8, h: 5 },
    size: { w: 4, h: 3 },
    permissions: ['checkouts:read'],
    config: z.strictObject({ days: z.union([z.literal(7), z.literal(30)]).default(7) }),
  },
  reviews_pending: { ...COUNT, permissions: ['reviews:read'], config: None },
  loyalty_overview: {
    ...LIST,
    max: { w: 6, h: 4 },
    size: { w: 4, h: 3 },
    permissions: ['loyalty:read'],
    config: None,
  },
  quick_actions: {
    min: { w: 3, h: 2 },
    max: { w: 6, h: 3 },
    size: { w: 4, h: 2 },
    permissions: [],
    /** Empty: every action the viewer may do. */
    config: z.strictObject({ actions: z.array(z.enum(HOME_QUICK_ACTIONS)).max(5).default([]) }),
  },
} as const satisfies Record<string, WidgetDefinition>;

export type HomeWidgetKey = keyof typeof HOME_WIDGETS;
export const HOME_WIDGET_KEYS = Object.keys(HOME_WIDGETS) as HomeWidgetKey[];
export const isHomeWidget = (key: string): key is HomeWidgetKey => Object.hasOwn(HOME_WIDGETS, key);

/** §5.4.1, one card of the grid. */
export type HomeWidget = {
  instance_id: string;
  widget_key: HomeWidgetKey;
  x: number;
  y: number;
  w: number;
  h: number;
  config: Record<string, unknown>;
};

type Box = Pick<HomeWidget, 'x' | 'y' | 'w' | 'h'>;
export const widgetsOverlap = (a: Box, b: Box) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

type Placed = [key: HomeWidgetKey, x: number, y: number, w: number, h: number];
const placed = (widgets: Placed[]): HomeWidget[] =>
  widgets.map(([widget_key, x, y, w, h], index) => ({
    instance_id: `w${String(index + 1)}`,
    widget_key,
    x,
    y,
    w,
    h,
    config: HOME_WIDGETS[widget_key].config.parse({}),
  }));

/** §8.7.2: by the key of the system role, and `default` for every other one. */
export const SYSTEM_HOME_LAYOUTS: Readonly<Record<string, readonly HomeWidget[]>> = {
  default: placed([
    ['orders_to_fulfill', 0, 0, 4, 2],
    ['returns_to_process', 4, 0, 4, 2],
    ['delivery_exceptions', 8, 0, 4, 2],
    ['low_stock', 0, 2, 8, 4],
    ['quick_actions', 8, 2, 4, 2],
    ['reviews_pending', 8, 4, 4, 2],
    ['abandoned_checkouts', 0, 6, 4, 3],
    ['incoming_transfers', 4, 6, 4, 3],
    ['open_stocktakes', 8, 6, 4, 3],
  ]),
  order_manager: placed([
    ['orders_to_fulfill', 0, 0, 4, 2],
    ['orders_to_capture', 4, 0, 4, 2],
    ['returns_to_process', 8, 0, 4, 2],
    ['delivery_exceptions', 0, 2, 4, 2],
    ['low_stock', 4, 2, 8, 4],
    ['quick_actions', 0, 4, 4, 2],
  ]),
  catalog_manager: placed([
    ['low_stock', 0, 0, 8, 4],
    ['reviews_pending', 8, 0, 4, 2],
    ['quick_actions', 8, 2, 4, 2],
  ]),
  marketing_manager: placed([
    ['abandoned_checkouts', 0, 0, 4, 3],
    ['loyalty_overview', 4, 0, 4, 3],
    ['quick_actions', 8, 0, 4, 3],
  ]),
  customer_support: placed([
    ['orders_to_fulfill', 0, 0, 4, 2],
    ['returns_to_process', 4, 0, 4, 2],
    ['reviews_pending', 8, 0, 4, 2],
    ['delivery_exceptions', 0, 2, 4, 2],
  ]),
};
