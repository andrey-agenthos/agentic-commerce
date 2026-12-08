/**
 * Built-in MCP toolsets (F04 §9.5.4). A toolset is a list of name patterns (`*` matches any run of
 * characters) over the generated tool names; an operation may also name toolsets itself with
 * `toolsets` in its definition (R-02). Custom toolsets (`mcp_toolset`) arrive with F04.18.
 */

/** The entities whose `*_get` and `*_list` tools make up `essentials` (9.5.4). */
const ESSENTIAL_ENTITIES = [
  'product',
  'variant',
  'category',
  'collection',
  'order',
  'customer',
  'checkout',
  'promotion',
  'voucher',
  'stock',
  'channel',
] as const;

export const BUILTIN_TOOLSETS: Readonly<Record<string, readonly string[]>> = {
  essentials: ESSENTIAL_ENTITIES.flatMap((entity) => [`${entity}_get`, `${entity}_list`]),
  catalog: [
    'product_*',
    'variant_*',
    'product_type_*',
    'attribute_*',
    'category_*',
    'collection_*',
    'brand_*',
    'tag_*',
    'product_media_*',
    'asset_*',
    'translation_*',
  ],
  inventory: ['warehouse_*', 'stock_*', 'stock_transfer_*', 'inventory_*'],
  pricing: ['price_list_*', 'channel_price_rule_*', 'tax_*', 'variant_channel_listing_*'],
  orders: [
    'order_*',
    'draft_order_*',
    'fulfillment_*',
    'return_*',
    'refund_*',
    'invoice_*',
    'checkout_*',
    'payment_transaction_*',
    'payment_refund_*',
  ],
  customers: ['customer_*', 'customer_group_*', 'review_*', 'wishlist_*', 'gdpr_request_*'],
  marketing: [
    'promotion_*',
    'voucher_*',
    'gift_card_*',
    'segment_*',
    'journey_*',
    'broadcast_*',
    'message_template_*',
    'loyalty_*',
    'referral_*',
    'product_relation_*',
    'recommendation_*',
  ],
  content: ['page_*', 'page_type_*', 'menu_*', 'url_redirect_*', 'seo_*', 'storefront_layout_*'],
  analytics: ['analytics_*', 'report_*', 'search_*'],
  operations: ['import_job_*', 'export_job_*', 'bulk_operation_*', 'integration_*'],
  settings: [
    'store_settings_*',
    'channel_*',
    'shipping_*',
    'payment_gateway_*',
    'notification_setting_*',
  ],
  developer: [
    'api_key_*',
    'webhook_*',
    'app_*',
    'domain_event_*',
    'api_request_log_*',
    'mcp_*',
    'storefront_client_*',
    'layout_definition_*',
  ],
  all: ['*'],
};

export const DEFAULT_TOOLSETS: readonly string[] = ['essentials'];

export function isBuiltinToolset(key: string): boolean {
  return Object.hasOwn(BUILTIN_TOOLSETS, key);
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*');
  return new RegExp(`^${escaped}$`);
}

const compiled = new Map<string, RegExp>();
function matches(pattern: string, name: string): boolean {
  let regexp = compiled.get(pattern);
  if (!regexp) {
    regexp = globToRegExp(pattern);
    compiled.set(pattern, regexp);
  }
  return regexp.test(name);
}

/** The built-in toolsets a tool belongs to: by name pattern and by the operation's own `toolsets`. */
export function toolsetsOf(toolName: string, declared: readonly string[]): string[] {
  const keys = new Set<string>(declared);
  for (const [key, patterns] of Object.entries(BUILTIN_TOOLSETS)) {
    if (patterns.some((pattern) => matches(pattern, toolName))) keys.add(key);
  }
  return [...keys].sort();
}

/** Parses `?toolsets=a,b` / `X-MCP-Toolsets`. Returns the unknown keys too, so the caller can refuse them. */
export function parseToolsetList(raw: string | undefined): { keys: string[]; unknown: string[] } {
  const keys = [
    ...new Set(
      (raw ?? '')
        .split(',')
        .map((key) => key.trim())
        .filter((key) => key !== ''),
    ),
  ];
  return { keys, unknown: keys.filter((key) => !isBuiltinToolset(key)) };
}
