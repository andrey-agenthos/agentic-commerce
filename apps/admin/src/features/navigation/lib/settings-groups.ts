import type { NavItem } from '@commerce/contracts';
import { type settingsGroupMessages } from './settings-hub-messages';

export type SettingsGroupKey = keyof typeof settingsGroupMessages;
export type SettingsGroup = { key: SettingsGroupKey; items: readonly NavItem[] };

/** The groups of the Settings page and the order of the cards in them (F25 12.2). */
export const SETTINGS_GROUPS: readonly { key: SettingsGroupKey; items: readonly string[] }[] = [
  {
    key: 'store',
    items: [
      'general_settings',
      'legal_settings',
      'branding_settings',
      'numbering_settings',
      'staff',
      'roles',
      'staff_alerts',
    ],
  },
  { key: 'markets', items: ['channels', 'languages', 'exchange_rates', 'taxes'] },
  {
    key: 'orders',
    items: ['order_settings', 'payments', 'hosted_checkout', 'discount_settings'],
  },
  { key: 'shipping', items: ['shipping', 'warehouses', 'inventory_reasons'] },
  {
    key: 'customers',
    items: ['notifications', 'messaging', 'customer_attributes', 'customer_data'],
  },
  {
    key: 'content',
    items: ['storefronts', 'media_settings', 'image_presets', 'seo_settings', 'search_settings'],
  },
  { key: 'data', items: ['data', 'snapshots', 'data_retention'] },
  { key: 'developers', items: ['api_keys', 'webhooks', 'mcp', 'developer_logs'] },
];

/** Puts the items this user may open into their groups. An item without a group lands in "Other". */
export function groupSettings(items: readonly NavItem[]): SettingsGroup[] {
  const pages = items.filter((item) => item.key !== 'settings_hub');
  // A page of an area (Image presets) has a card of its own only when a group names it.
  const byKey = new Map(
    pages.flatMap((item) => [item, ...item.children]).map((item) => [item.key, item]),
  );
  const grouped = new Set(SETTINGS_GROUPS.flatMap((group) => group.items));
  const groups: SettingsGroup[] = SETTINGS_GROUPS.map((group) => ({
    key: group.key,
    items: group.items.flatMap((key) => byKey.get(key) ?? []),
  }));
  groups.push({ key: 'other', items: pages.filter((item) => !grouped.has(item.key)) });
  return groups.filter((group) => group.items.length > 0);
}
