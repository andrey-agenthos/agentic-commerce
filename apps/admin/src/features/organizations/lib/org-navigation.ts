import {
  Building2,
  CreditCard,
  Home,
  KeyRound,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  Lock,
  type LucideIcon,
} from 'lucide-react';
import type { MessageDescriptor } from '../../../shared/i18n';
import { orgLayoutMessages } from '../layout-messages';

export type OrgNavItem = {
  key: string;
  /** Relative to `/o/{org}`; empty for the overview. */
  path: string;
  /** The permission that shows the item (F25 §12.1 "Visible if"); empty for any member. */
  permission: string;
  label: MessageDescriptor;
  icon: LucideIcon;
};

export type OrgNavSection = {
  key: string;
  label: MessageDescriptor | null;
  items: readonly OrgNavItem[];
};

const item = (
  key: keyof typeof orgLayoutMessages.items,
  path: string,
  permission: string,
  icon: LucideIcon,
): OrgNavItem => ({ key, path, permission, label: orgLayoutMessages.items[key], icon });

/** The organization navigation as data (§8.1 `visible_if`). The Stores group sits between the first two. */
export const ORG_NAVIGATION: readonly OrgNavSection[] = [
  { key: 'home', label: null, items: [item('overview', '', '', Home)] },
  {
    key: 'organization',
    label: orgLayoutMessages.sections.organization,
    items: [
      item('members', '/members', 'org.members:read', Users),
      item('roles', '/roles', 'org.roles:read', ShieldCheck),
      item('security', '/security/sso', 'org.sso:read', Lock),
      item('billing', '/billing', 'org.billing:read', CreditCard),
      item('audit_log', '/audit-log', 'org.audit_log:read', ScrollText),
      item('settings', '/settings', 'org.settings:read', Settings),
    ],
  },
  {
    key: 'developers',
    label: orgLayoutMessages.sections.developers,
    items: [item('api_keys', '/api-keys', 'org.api_keys:read', KeyRound)],
  },
];

export const STORES_ITEM: OrgNavItem = {
  key: 'stores',
  path: '/stores',
  permission: 'org.stores:read',
  label: orgLayoutMessages.sections.stores,
  icon: Building2,
};

/**
 * The items a member may see. `permissions` is null while no organization-level permission source
 * exists (F02 owns it): every member sees every item and the API refuses what they may not open.
 */
export function visibleOrgItems(
  items: readonly OrgNavItem[],
  permissions: ReadonlySet<string> | null,
): OrgNavItem[] {
  return items.filter(
    (entry) => entry.permission === '' || permissions === null || permissions.has(entry.permission),
  );
}

/** Whether `pathname` (relative to `/o/{org}`) belongs to the item: the overview only matches exactly. */
export function isOrgItemActive(entry: OrgNavItem, relative: string): boolean {
  if (entry.path === '') return relative === '' || relative === '/';
  const base =
    entry.key === 'security' ? '/security' : entry.key === 'billing' ? '/billing' : entry.path;
  return relative === base || relative.startsWith(`${base}/`);
}
