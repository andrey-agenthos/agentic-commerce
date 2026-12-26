// F25 §5.4, §8.7 (slice F25.10): the arrangement of the home widgets per person, role and
// environment. Handlers: apps/api/src/dashboard-layouts.
import { z } from 'zod';
import {
  HOME_GRID_COLUMNS,
  HOME_LAYOUT_KEYS,
  HOME_MAX_WIDGETS,
  HOME_WIDGET_KEYS,
} from '../home-widgets.js';
import { registry } from './registry.js';

const Ref = z.string().min(1).max(100);
const LayoutKey = z.enum(HOME_LAYOUT_KEYS).default('home');
const SharedScope = z.enum(['role', 'environment_default']);
const Ok = z.object({ ok: z.literal(true) });

const WidgetInput = z.object({
  instance_id: z.string().min(1).max(40),
  /** An unknown key answers `WIDGET_UNKNOWN`. */
  widget_key: z.string().min(1).max(100),
  x: z.number().int().min(0).max(HOME_GRID_COLUMNS),
  y: z.number().int().min(0).max(1000),
  w: z.number().int().min(1).max(HOME_GRID_COLUMNS),
  h: z.number().int().min(1).max(HOME_GRID_COLUMNS),
  config: z.record(z.string(), z.unknown()).default({}),
});
const Widgets = z.array(WidgetInput).max(HOME_MAX_WIDGETS);

export const DashboardLayoutSchema = z.object({
  layout_key: z.enum(HOME_LAYOUT_KEYS),
  resolved_from: z.enum(['user', 'role', 'environment_default', 'system']),
  /** The role whose layout it is, when `resolved_from` is `role`. */
  role: z.object({ id: z.string(), name: z.string() }).nullable(),
  widgets: z.array(
    WidgetInput.extend({
      widget_key: z.enum(HOME_WIDGET_KEYS),
      config: z.record(z.string(), z.unknown()),
      /** False when the caller lacks the permission of the widget: it is kept, not shown. */
      visible: z.boolean(),
    }),
  ),
  /** Null for the system default, which is not stored. */
  version: z.number().int().nullable(),
});
export type DashboardLayout = z.infer<typeof DashboardLayoutSchema>;

export const SharedLayoutSchema = z.object({
  scope: SharedScope,
  role: z.object({ id: z.string(), name: z.string() }).nullable(),
  version: z.number().int(),
  updated_at: z.string(),
});

export const dashboardLayoutGet = registry.define({
  name: 'dashboard_layout.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get my home layout',
  summary:
    'The home layout of the caller: their own, else the layout of their highest role that has one, else the default of the environment, else the built-in one (`resolved_from`). `visible` is false for a widget whose permission the caller lacks.',
  input: z.object({ layout_key: LayoutKey }),
  output: DashboardLayoutSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { method: 'GET', path: '/dashboard-layout' },
});

export const dashboardLayoutSaveMine = registry.define({
  name: 'dashboard_layout.save_mine',
  surface: 'admin',
  kind: 'action',
  title: 'Save my home layout',
  summary:
    'Stores the layout of the caller. Widgets must be of the catalog, fit in 12 columns, keep to their sizes and not overlap (`WIDGET_UNKNOWN`, `WIDGET_SIZE_INVALID`, `WIDGET_CONFIG_INVALID`, `LAYOUT_OVERLAP`).',
  input: z.object({ layout_key: LayoutKey, widgets: Widgets }),
  output: DashboardLayoutSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { path: '/dashboard-layout/mine' },
});

export const dashboardLayoutResetMine = registry.define({
  name: 'dashboard_layout.reset_mine',
  surface: 'admin',
  kind: 'action',
  title: 'Reset my home layout',
  summary: 'Removes the layout of the caller and answers the one that applies then.',
  input: z.object({ layout_key: LayoutKey }),
  output: DashboardLayoutSchema,
  permissions: ['dashboard:read'],
  mcp: { exclude: true },
  http: { path: '/dashboard-layout/reset' },
});

export const dashboardLayoutListShared = registry.define({
  name: 'dashboard_layout.list_shared',
  surface: 'admin',
  kind: 'read_action',
  title: 'List shared home layouts',
  summary:
    'The stored default of the environment and of each role, and the roles a layout can be saved for.',
  input: z.object({ layout_key: LayoutKey }),
  output: z.object({
    items: z.array(SharedLayoutSchema),
    roles: z.array(z.object({ id: z.string(), name: z.string() })),
  }),
  permissions: ['dashboard:manage_layouts'],
  mcp: { exclude: true },
  http: { method: 'GET', path: '/dashboard-layout/shared' },
});

export const dashboardLayoutSaveShared = registry.define({
  name: 'dashboard_layout.save_shared',
  surface: 'admin',
  kind: 'action',
  title: 'Save a shared home layout',
  summary:
    'Stores the default layout of a role or of the environment, for everyone without their own. `expected_version` guards against a change by someone else (`CONFLICT`).',
  input: z.object({
    layout_key: LayoutKey,
    scope: SharedScope,
    role_id: Ref.optional(),
    widgets: Widgets,
    expected_version: z.number().int().min(1).optional(),
  }),
  output: SharedLayoutSchema,
  permissions: ['dashboard:manage_layouts'],
  mcp: { exclude: true },
  http: { path: '/dashboard-layout/shared' },
});

export const dashboardLayoutDeleteShared = registry.define({
  name: 'dashboard_layout.delete_shared',
  surface: 'admin',
  kind: 'action',
  title: 'Delete a shared home layout',
  summary: 'Removes the default layout of a role or of the environment.',
  input: z.object({ layout_key: LayoutKey, scope: SharedScope, role_id: Ref.optional() }),
  output: Ok,
  permissions: ['dashboard:manage_layouts'],
  mcp: { exclude: true },
  http: { path: '/dashboard-layout/shared/delete' },
});
