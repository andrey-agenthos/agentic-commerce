import { defineMessage, type MessageDescriptor } from '../../../shared/i18n';

const m = (key: string, source: string): MessageDescriptor =>
  defineMessage({ key: `shell.settings_hub.${key}`, source });

export const settingsHubMessages = {
  title: m('title', 'Settings'),
  search: m('search', 'Search settings'),
  empty: m('empty', 'No settings match “{query}”'),
} as const;

export const settingsGroupMessages = {
  store: m('group_store', 'Store'),
  markets: m('group_markets', 'Markets & channels'),
  orders: m('group_orders', 'Orders & checkout'),
  shipping: m('group_shipping', 'Shipping & inventory'),
  customers: m('group_customers', 'Customers & messages'),
  content: m('group_content', 'Content & search'),
  data: m('group_data', 'Data'),
  developers: m('group_developers', 'Developers'),
  other: m('group_other', 'Other'),
} as const;

/** One line per settings page, by navigation item key. */
export const settingsDescriptionMessages: Readonly<Record<string, MessageDescriptor>> = {
  general_settings: m('general', 'Store name, support contacts, time zone and units'),
  legal_settings: m('legal', 'Company details, VAT ID and policy links'),
  branding_settings: m('branding', 'Logos, colours and the look of your emails'),
  numbering_settings: m('numbering', 'Number formats for orders, invoices and returns'),
  staff: m('staff', 'People with access to this store'),
  roles: m('roles', 'What each role can see and do'),
  staff_alerts: m('staff_alerts', 'The alerts you receive yourself'),
  channels: m('channels', 'Where you sell, with currency and countries'),
  languages: m('languages', 'Languages of your content and their translations'),
  exchange_rates: m('exchange_rates', 'Currencies and how prices are converted'),
  taxes: m('taxes', 'Tax classes, rates and a tax simulator'),
  order_settings: m('orders', 'How orders are handled in each channel'),
  payments: m('payments', 'Payment providers and methods'),
  hosted_checkout: m('hosted_checkout', 'The ready-made checkout page and payment links'),
  discount_settings: m('discounts', 'Gift card expiry, code rules and store credit'),
  shipping: m('shipping', 'Zones, methods, carriers and packages'),
  warehouses: m('warehouses', 'Places you keep stock and ship from'),
  inventory_reasons: m('inventory_reasons', 'Reasons staff pick when they adjust stock'),
  customer_attributes: m('customer_attributes', 'Extra fields on customer profiles'),
  customer_data: m('customer_data', 'Customer data and events used in campaigns'),
  notifications: m('notifications', 'Emails and texts customers get about orders'),
  messaging: m('messaging', 'Email and SMS providers, senders and limits'),
  media_settings: m('media', 'Upload limits, privacy and delivery of files'),
  image_presets: m('image_presets', 'Image sizes your storefront can ask for'),
  seo_settings: m('seo', 'Search engine defaults for your pages'),
  search_settings: m('search_settings', 'How search works in your storefront'),
  storefronts: m('storefronts', 'The shops and apps that show your layouts'),
  data: m('data', 'Bring data in, take it out and follow jobs'),
  snapshots: m('snapshots', 'Back up, restore or reset this environment'),
  data_retention: m('data_retention', 'How long personal data and logs are kept'),
  api_keys: m('api_keys', 'Keys for your storefront and other systems'),
  webhooks: m('webhooks', 'Send events to your own systems'),
  mcp: m('mcp', 'Connect AI assistants to this store'),
  developer_logs: m('developer_logs', 'API requests and events, for debugging'),
};
