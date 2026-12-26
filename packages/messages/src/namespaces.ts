/** F26 §5.2: one row of `ui_namespace`. */
export const NAMESPACE_SURFACES = [
  'dashboard',
  'emails',
  'api_messages',
  'storefront_messages',
  'platform_console',
  'shared',
] as const;
export type NamespaceSurface = (typeof NAMESPACE_SURFACES)[number];

export const NAMESPACE_LOADS = ['eager', 'route', 'on_demand'] as const;
export type NamespaceLoad = (typeof NAMESPACE_LOADS)[number];

export interface NamespaceDefinition {
  readonly key: string;
  readonly owner_module: string;
  readonly surface: NamespaceSurface;
  readonly load: NamespaceLoad;
  /** F26 §8.8 rule 8: words an English source of this namespace may not contain. */
  readonly banned_words?: readonly string[];
  /** Keys with this prefix may use the banned words (technical texts behind a switch). */
  readonly banned_exempt_prefix?: string;
}

const ns = (
  key: string,
  owner_module: string,
  surface: NamespaceSurface,
  load: NamespaceLoad = 'route',
): NamespaceDefinition => ({ key, owner_module, surface, load });

/**
 * The namespaces registered in v1 (F26 §5.2). The same rows are seeded by the migration that
 * creates `ui_namespace`; a test keeps the two in step. A module that needs a new namespace
 * adds it here and to a migration, in its own slice.
 */
export const NAMESPACES: readonly NamespaceDefinition[] = [
  ns('shell', 'F25', 'dashboard', 'eager'),
  ns('errors', 'F04', 'shared', 'eager'),
  ns('enums_core', 'F26', 'shared', 'eager'),
  ns('auth', 'F01', 'dashboard'),
  ns('org', 'F02', 'dashboard'),
  ns('billing', 'F03', 'dashboard'),
  ns('developers', 'F04', 'dashboard'),
  ns('settings', 'F05', 'dashboard'),
  ns('attributes', 'F06', 'dashboard'),
  ns('products', 'F07', 'dashboard'),
  ns('catalog', 'F08', 'dashboard'),
  ns('media', 'F09', 'dashboard'),
  ns('inventory', 'F10', 'dashboard'),
  ns('merch', 'F11', 'dashboard'),
  ns('pricing', 'F12', 'dashboard'),
  ns('discounts', 'F13', 'dashboard'),
  ns('customers', 'F14', 'dashboard'),
  ns('checkout', 'F15', 'dashboard'),
  ns('payments', 'F16', 'dashboard'),
  ns('shipping', 'F17', 'dashboard'),
  ns('orders', 'F18', 'dashboard'),
  ns('automation', 'F19', 'dashboard'),
  ns('loyalty', 'F20', 'dashboard'),
  ns('content', 'F21', 'dashboard'),
  ns('analytics', 'F22', 'dashboard'),
  ns('data', 'F23', 'dashboard'),
  ns('integrations', 'F24', 'dashboard'),
  ns('i18n', 'F26', 'dashboard'),
  ns('emails_staff', 'F26', 'emails'),
  ns('notifications', 'F25', 'dashboard'),
  ns('activity', 'F02', 'dashboard'),
  ns('assistant', 'F25', 'dashboard'),
  ns('storefront', 'F26', 'storefront_messages'),
  ns('console', 'F26', 'platform_console'),
  ns('hosted_checkout', 'F30', 'storefront_messages'),
  {
    ...ns('campaigns', 'F19', 'dashboard'),
    // F19 §8.20.6 (03 R-31): the merchant reads everyday words.
    banned_words: [
      'event',
      'attribute',
      'node',
      'port',
      'segment',
      'enrollment',
      'payload',
      'webhook',
      'Liquid',
      'JSON',
      'boolean',
      'null',
      'timestamp',
      'trigger',
      'concurrency',
      'suppression',
      'UTM',
    ],
    banned_exempt_prefix: 'campaigns.dev.',
  },
  ns('home', 'F25', 'dashboard'),
];

const namespaceKeys = new Set(NAMESPACES.map((n) => n.key));

/**
 * The banned words an English source message contains (whole word, any case, also with a plural
 * "s"), for the namespace of its key.
 */
export function bannedWordsIn(key: string, source: string): string[] {
  const namespace = NAMESPACES.find((n) => key.startsWith(`${n.key}.`));
  if (!namespace?.banned_words) return [];
  if (namespace.banned_exempt_prefix && key.startsWith(namespace.banned_exempt_prefix)) return [];
  // ICU argument names and tags are not words the reader sees.
  const visible = source.replace(/\{\s*[a-z0-9_]+\s*(?=[,}])/gi, '{').replace(/<\/?[a-z]+>/g, ' ');
  return namespace.banned_words.filter((word) =>
    new RegExp(`(?<![\\p{L}\\p{N}_])${word}s?(?![\\p{L}\\p{N}_])`, 'iu').test(visible),
  );
}

export function isRegisteredNamespace(key: string): boolean {
  return namespaceKeys.has(key);
}

/**
 * Namespaces the dashboard declared before F26 §5.2 listed them (screens built ahead of their
 * namespace row). They are tolerated for stand-in declarations only, each one is reported by the
 * check, and none may be added: register the namespace here and in a migration, or use a
 * registered one. Remove an entry when its messages move.
 */
export const LEGACY_NAMESPACES: ReadonlySet<string> = new Set([
  'account',
  'channel_filter',
  'channels',
  'env',
  'exchange_rates',
  'form',
  'inputs',
  'languages',
  'list',
  'pages',
  'roles',
  'staff_alerts',
  'taxes',
  'translations',
  'ui',
  'views',
]);
