// F25 §12.2: the store dashboard's left navigation, declared once as data (§8.1).
// `dashboard.navigation` resolves it per user and environment; the dashboard maps `labelKey` to a
// message (a test in apps/admin keeps the two in step). Section order is fixed (§12.2 rules).
import { allOf, anyOf, type PermissionExpression } from './expression.js';

export type NavBadgeSource =
  | 'orders_unfulfilled_paid'
  | 'returns_requested'
  | 'reviews_pending'
  | 'inventory_low_stock'
  | 'gdpr_requests_open'
  | 'snapshot_operations_running'
  | 'webhooks_failing'
  | 'jobs_running'
  | 'extensions_problems';

export type NavNodeDefinition = {
  key: string;
  /** F26 message key (`shell.nav.<key>`). */
  labelKey: string;
  /** Relative to `/{org}/{store}/{env}`. */
  route: string;
  icon?: string;
  /** `null`: every member sees it. */
  visibleIf: PermissionExpression | null;
  /** F03 entitlement key (§5.15): without it the item shows an "Upgrade" badge (BR-F25-02). */
  planFeature?: string;
  badgeSource?: NavBadgeSource;
  /** The page is specified but not built: nobody sees the item. Remove the flag with the page's slice. */
  planned?: true;
  /** A model behind the daily work (types, attributes): below a divider, with a gear, in quiet text. */
  setup?: true;
  /**
   * Pages of the same area. The sidebar shows only the parent; the area's pages are tabs next to
   * the title, and ⌘K lists them. Without the parent's permission they stand on their own.
   * A child with the parent's own route names the parent's tab.
   */
  children?: readonly NavNodeDefinition[];
};

export type NavSectionDefinition = {
  key: string;
  labelKey: string;
  /** The F04 `navigation.<mount>` extension point whose app items end this section. */
  mountKey: string | null;
  items: readonly NavNodeDefinition[];
};

function node(
  key: string,
  route: string,
  visibleIf: PermissionExpression | null,
  extra: Partial<
    Pick<
      NavNodeDefinition,
      'icon' | 'planFeature' | 'badgeSource' | 'planned' | 'setup' | 'children'
    >
  > = {},
): NavNodeDefinition {
  return { key, labelKey: `shell.nav.${key}`, route, visibleIf, ...extra };
}

function section(
  key: string,
  mountKey: string | null,
  items: readonly NavNodeDefinition[],
): NavSectionDefinition {
  return { key, labelKey: `shell.nav.section_${key}`, mountKey, items };
}

export const STORE_NAVIGATION: readonly NavSectionDefinition[] = [
  section('home', null, [node('home', '/', null, { icon: 'home' })]),
  section('orders', 'orders', [
    node('orders', '/orders', 'orders:read', {
      icon: 'receipt',
      badgeSource: 'orders_unfulfilled_paid',
      children: [node('shipments', '/shipments', 'orders:read')],
    }),
    node('draft_orders', '/draft-orders', 'draft_orders:read'),
    node('returns', '/returns', 'returns:read', { badgeSource: 'returns_requested' }),
    node('checkouts', '/checkouts', 'checkouts:read', { planned: true }),
  ]),
  section('catalog', 'catalog', [
    node('products', '/products', 'products:read', {
      icon: 'package',
      children: [
        node('tags', '/tags', 'tags:read'),
        node('bundles_relations', '/merchandising/relations', 'merchandising:read'),
        node('products_trash', '/products/trash', 'products:delete'),
      ],
    }),
    node('categories', '/categories', 'categories:read'),
    node('collections', '/collections', 'collections:read'),
    node('brands', '/brands', 'brands:read'),
    node('inventory', '/inventory', 'inventory:read', {
      badgeSource: 'inventory_low_stock',
      children: [
        node('inventory_movements', '/inventory/movements', 'inventory:read'),
        node('inventory_transfers', '/inventory/transfers', 'inventory:read'),
        node('inventory_stocktakes', '/inventory/stocktakes', 'inventory:read'),
        node('inventory_notify_me', '/inventory/notify-me', 'inventory:read'),
      ],
    }),
    node('price_lists', '/price-lists', 'price_lists:read', {
      children: [node('channel_pricing', '/price-lists/channel-pricing', 'price_lists:read')],
    }),
    node('media', '/media', 'assets:read'),
    node('product_types', '/product-types', 'product_types:read', { setup: true }),
    node('attributes', '/attributes', 'attributes:read', {
      setup: true,
      children: [node('attribute_groups', '/attributes/groups', 'attributes:read')],
    }),
  ]),
  section('customers', 'customers', [
    node('customers', '/customers', 'customers:read', { icon: 'users' }),
    node('customer_groups', '/customer-groups', 'customers:read'),
    node('reviews', '/reviews', 'reviews:read', { badgeSource: 'reviews_pending' }),
    node('wishlists', '/wishlists', 'customers:read', { planned: true }),
    node('gdpr_requests', '/customers/gdpr-requests', 'customers:read', {
      badgeSource: 'gdpr_requests_open',
    }),
    node('customer_types', '/customers/types', 'customers:read', { setup: true, planned: true }),
  ]),
  section('marketing', 'marketing', [
    node(
      'campaigns',
      '/campaigns',
      anyOf('campaigns:read', 'automations:read', 'messages:read', 'segments:read'),
      {
        children: [
          node('automations', '/campaigns?tab=automations', 'automations:read'),
          node('one_time_emails', '/campaigns?tab=one_time', 'messages:read'),
          node('segments', '/campaigns?tab=audiences', 'segments:read'),
          node('message_templates', '/templates', 'templates:read'),
          node('message_log', '/messages', 'messages:read'),
          node('deliverability', '/deliverability', 'messages:read'),
        ],
      },
    ),
    node('discounts', '/promotions', 'discounts:read', {
      children: [
        node('promotions', '/promotions', 'discounts:read'),
        node('vouchers', '/vouchers', 'discounts:read'),
        node('promotions_calendar', '/promotions/calendar', 'discounts:read'),
      ],
    }),
    node('gift_cards', '/gift-cards', 'gift_cards:read', {
      children: [
        node(
          'gift_card_liability',
          '/gift-cards/liability',
          allOf('gift_cards:read', 'analytics:read'),
        ),
      ],
    }),
    node('store_credit', '/store-credit', 'store_credit:read', { planned: true }),
    node('loyalty', '/loyalty', 'loyalty:read', {
      planFeature: 'loyalty.enabled',
      children: [
        node('referrals', '/loyalty/referrals', 'loyalty:read', {
          planFeature: 'loyalty.enabled',
          planned: true,
        }),
      ],
    }),
    node('merchandising', '/merchandising', 'merchandising:read', {
      children: [
        node('merchandising_suggestions', '/merchandising/suggestions', 'merchandising:read'),
        node('relation_rules', '/merchandising/rules', 'merchandising:read'),
        node('placements', '/merchandising/placements', 'merchandising:read'),
        node('merchandising_settings', '/merchandising/settings', 'merchandising:read'),
      ],
    }),
    node('seo', '/marketing/seo', 'seo:read', {
      children: [
        node('redirects', '/marketing/seo', 'seo:read'),
        node('seo_audit', '/marketing/seo/audit', 'seo:read'),
      ],
    }),
    node('marketing_analytics', '/analytics/marketing', 'analytics:read', { planned: true }),
  ]),
  section('content', 'content', [
    node('pages', '/pages', 'pages:read'),
    node('menus', '/menus', 'menus:read'),
    node('layouts', '/layouts', 'layouts:read'),
    node('page_types', '/page-types', 'page_types:read', { setup: true }),
  ]),
  section('analytics', 'analytics', [
    node('analytics_overview', '/analytics', 'analytics:read', { planned: true }),
    node('reports', '/analytics/reports', 'reports:read', { planned: true }),
    node('live_view', '/analytics/live', 'analytics:read', { planned: true }),
    node('search_insights', '/analytics/search', 'analytics:read'),
  ]),
  section('extensions', 'apps', [
    node('extensions_installed', '/extensions', anyOf('apps:read', 'integrations:read'), {
      badgeSource: 'extensions_problems',
    }),
    node('extensions_explore', '/extensions/explore', anyOf('apps:read', 'integrations:read')),
  ]),
  section('settings', null, [
    node('settings_hub', '/settings', 'settings:read', { icon: 'settings' }),
    node('general_settings', '/settings/general', 'settings:read'),
    node('legal_settings', '/settings/legal', 'settings:read'),
    node('branding_settings', '/settings/branding', 'settings:read'),
    node('numbering_settings', '/settings/numbering', 'settings:read'),
    node('data_retention', '/settings/data-retention', 'settings:read'),
    node('discount_settings', '/settings/discounts', 'discounts:read'),
    node('media_settings', '/settings/media', 'assets:read', {
      children: [node('image_presets', '/settings/media/presets', 'assets:read')],
    }),
    node('snapshots', '/settings/snapshots', 'org.environments:read', {
      badgeSource: 'snapshot_operations_running',
      planned: true,
    }),
    node('staff', '/settings/staff', 'org.members:read', { planned: true }),
    node('roles', '/settings/roles', 'org.roles:read', { planned: true }),
    node('customer_attributes', '/attributes?type=customer', 'customers:read'),
    node('customer_data', '/settings/customer-data', 'automations:read'),
    node('channels', '/settings/channels', 'channels:read'),
    node('languages', '/settings/languages', 'translations:read', {
      children: [
        node('languages_list', '/settings/languages', 'translations:read'),
        node('translations', '/translations', 'translations:read'),
      ],
    }),
    node('exchange_rates', '/settings/exchange-rates', 'settings:read'),
    node('taxes', '/settings/taxes', 'taxes:read'),
    node('shipping', '/settings/shipping', 'shipping:read', {
      children: [
        node('shipping_zones', '/settings/shipping', 'shipping:read'),
        node('shipping_carriers', '/settings/shipping/carriers', 'shipping:read'),
        node('shipping_packages', '/settings/shipping/packages', 'shipping:read'),
        node('shipping_coverage', '/settings/shipping/coverage', 'shipping:read'),
        node('shipping_test', '/settings/shipping/test', 'shipping:read'),
      ],
    }),
    node('warehouses', '/settings/warehouses', 'warehouses:read'),
    node('inventory_reasons', '/settings/inventory-reasons', 'inventory:read'),
    node('payments', '/settings/payments', 'payments:read', { planned: true }),
    node('hosted_checkout', '/settings/checkout/hosted', 'checkouts:read', {
      children: [node('payment_links', '/settings/checkout/hosted/links', 'checkouts:read')],
    }),
    node('seo_settings', '/settings/seo', 'seo:read'),
    node('order_settings', '/settings/orders', 'channels:read', {
      children: [node('order_reasons', '/settings/orders/reasons', 'channels:read')],
    }),
    node('notifications', '/settings/notifications', 'messages:read'),
    node('messaging', '/settings/messaging', 'messages:read'),
    node('search_settings', '/settings/search', 'search_settings:read', {
      children: [
        node('search_general', '/settings/search?tab=general', 'search_settings:read'),
        node('search_fields', '/settings/search?tab=fields', 'search_settings:read'),
        node('search_facets', '/settings/search?tab=facets', 'search_settings:read'),
        node('search_synonyms', '/settings/search?tab=synonyms', 'search_settings:read'),
        node('search_redirects', '/settings/search?tab=redirects', 'search_settings:read'),
        node('search_rules', '/settings/search?tab=rules', 'search_settings:read'),
        node('search_index', '/settings/search?tab=index', 'search_settings:read'),
      ],
    }),
    node('storefronts', '/settings/storefronts', 'layout_definitions:read'),
    node('api_keys', '/settings/developers/api-keys', 'api_keys:read', { planned: true }),
    node('webhooks', '/settings/developers/webhooks', 'webhooks:read', {
      badgeSource: 'webhooks_failing',
      planned: true,
    }),
    node('mcp', '/settings/developers/mcp', 'api_keys:read', { planned: true }),
    node('developer_logs', '/settings/developers/logs', 'developer_logs:read', { planned: true }),
    node('data', '/settings/data', anyOf('imports:read', 'exports:read'), {
      badgeSource: 'jobs_running',
      planned: true,
    }),
    node('staff_alerts', '/account/notifications', null),
  ]),
];

/** Every node of a navigation definition, depth first. */
export function flattenNavigation(
  sections: readonly NavSectionDefinition[] = STORE_NAVIGATION,
): NavNodeDefinition[] {
  const out: NavNodeDefinition[] = [];
  const walk = (nodes: readonly NavNodeDefinition[]) => {
    for (const item of nodes) {
      out.push(item);
      if (item.children) walk(item.children);
    }
  };
  for (const entry of sections) walk(entry.items);
  return out;
}
