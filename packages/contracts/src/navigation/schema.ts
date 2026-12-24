// F25 §8.1 / §9.1: the resolved navigation tree `dashboard.navigation` returns.
import { z } from 'zod';

/** A count chip, capped at "99+" (§8.1): `count` is at most 99 and `capped` marks "more than 99". */
export const NavBadgeSchema = z.object({
  count: z.number().int().min(1).max(99),
  capped: z.boolean(),
});
export type NavBadge = z.infer<typeof NavBadgeSchema>;

export type NavItem = {
  key: string;
  /** F26 message key of the label; `null` for user-named items (pinned views), which carry `label`. */
  label_key: string | null;
  label: string | null;
  /** Relative to `/{org}/{store}/{env}`, except `/account/…` (the personal account, F25 12.2). */
  route: string;
  icon: string | null;
  badge: NavBadge | null;
  /** Plan-gated (F03): shown with an "Upgrade" badge and opens the upsell page (BR-F25-02). */
  upsell: boolean;
  /** The entitlement key behind `upsell`, for the upsell page. */
  plan_feature: string | null;
  /** A model behind the daily work (types, attributes): shown quietly below the section's other items. */
  setup: boolean;
  /** Pages of the same area: not in the sidebar, but in the parent's page header and ⌘K (F25 12.2). */
  children: NavItem[];
};

export const NavItemSchema: z.ZodType<NavItem, NavItem> = z.lazy(() =>
  z.object({
    key: z.string(),
    label_key: z.string().nullable(),
    label: z.string().nullable(),
    route: z.string(),
    icon: z.string().nullable(),
    badge: NavBadgeSchema.nullable(),
    upsell: z.boolean(),
    plan_feature: z.string().nullable(),
    setup: z.boolean(),
    children: z.array(NavItemSchema),
  }),
);

export const NavSectionSchema = z.object({
  key: z.string(),
  label_key: z.string(),
  items: z.array(NavItemSchema).min(1),
});
export type NavSection = z.infer<typeof NavSectionSchema>;

export const NavigationSchema = z.object({ sections: z.array(NavSectionSchema) });
export type Navigation = z.infer<typeof NavigationSchema>;
