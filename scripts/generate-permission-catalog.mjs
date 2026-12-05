// Generates the permission catalog and the system role matrices from spec/features/F02 §11.2–11.3.
//   node scripts/generate-permission-catalog.mjs
// Writes packages/contracts/src/permissions/catalog.generated.ts and prints the SQL seed to
// the generated block of packages/db/migrations/0017_permission_catalog_seed.sql with `--sql`.
import { readFileSync, writeFileSync } from 'node:fs';

const spec = readFileSync('spec/features/F02-organizations-rbac.md', 'utf8').split('\n');
const from = spec.findIndex((line) => line.startsWith('### 11.2 Full permission catalog'));
const to = spec.findIndex((line) => line.startsWith('### 11.3 System role definitions'));
const lines = spec.slice(from, to);

const ORG_ROLES = ['owner', 'admin', 'billing_manager', 'developer', 'member'];
const STORE_ROLES = [
  'store_admin',
  'catalog_manager',
  'order_manager',
  'marketing_manager',
  'customer_support',
  'read_only',
];

const GROUPS = {
  F01: 'organization',
  F02: 'organization',
  F03: 'billing',
  F04: 'developer',
  F05: 'settings',
  F06: 'catalog',
  F07: 'catalog',
  F08: 'catalog',
  F09: 'media',
  F10: 'inventory',
  F11: 'catalog',
  F12: 'pricing',
  F13: 'marketing',
  F14: 'customers',
  F15: 'checkout',
  F16: 'payments',
  F17: 'shipping',
  F18: 'orders',
  F19: 'marketing',
  F20: 'marketing',
  F21: 'content',
  F22: 'analytics',
  F23: 'data',
  F24: 'integrations',
  F25: 'dashboard',
  F26: 'organization',
  F27: 'storefront',
};

// §11.2.3 "Implication exceptions"; everything else implies `<resource>:read`.
const IMPLIES = {
  'products:read_cost': ['products:read'],
  'assets:read_private': ['assets:read'],
  'gift_cards:reveal_code': ['gift_cards:read'],
  'orders:refund': ['orders:read', 'payments:read'],
  'orders:fulfill': ['orders:read', 'inventory:read', 'shipping:read'],
  'customers:impersonate': ['customers:read'],
  'draft_orders:complete': ['draft_orders:read'],
  'exports:run': ['exports:read'],
  'imports:run': ['imports:read'],
  'layouts:structure': ['layouts:write'],
  'layouts:write': ['layouts:read'],
  'layouts:publish': ['layouts:read'],
  'layout_definitions:write': ['layout_definitions:read'],
  'campaigns:write': ['campaigns:read'],
};
const NOT_GRANTABLE = new Set(['inventory:sync']);
const ENTITLEMENT = { F20: 'loyalty.enabled' };

const cell = (value) => value.trim() === '✔';
const humanize = (text) => text.replaceAll('_', ' ');
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);

const permissions = [];
const grants = Object.fromEntries([...ORG_ROLES, ...STORE_ROLES].map((key) => [key, []]));
let sort = 0;

for (const line of lines) {
  if (!line.startsWith('| `')) continue;
  const cols = line
    .split('|')
    .slice(1, -1)
    .map((c) => c.trim());
  const code = cols[0].replaceAll('`', '');
  const isOrg = code.startsWith('org.');
  let description, module, channel, sensitive, flags;
  if (cols.length === 8) {
    // org: Code | Module | S | Owner | Admin | Billing mgr | Developer | Member
    [, module] = cols;
    description = null;
    channel = false;
    sensitive = cell(cols[2]);
    flags = Object.fromEntries(ORG_ROLES.map((key, i) => [key, cell(cols[3 + i])]));
  } else if (cols.length === 12) {
    // env: Code | Description | Mod | Ch | S | SA CM OM MM CS RO | Dev
    [, description, module] = cols;
    channel = cell(cols[3]);
    sensitive = cell(cols[4]);
    flags = Object.fromEntries(
      [...STORE_ROLES, 'developer'].map((key, i) => [key, cell(cols[5 + i])]),
    );
  } else continue;
  const earlier = permissions.find((p) => p.code === code);
  if (earlier) {
    // Renamed codes appear in §11.2.2 and §11.2.3 (e.g. `shipping:labels`): grants are merged.
    earlier.is_sensitive ||= sensitive;
    earlier.is_channel_scoped ||= channel;
    for (const [key, on] of Object.entries(flags)) {
      if (on && !grants[key].includes(code)) grants[key].push(code);
    }
    continue;
  }
  const [resource, action] = code.split(':');
  const name = isOrg
    ? sentence(`${humanize(action)} ${humanize(resource.slice(4))}`)
    : sentence(`${humanize(action)} ${humanize(resource)}`);
  const readCode = `${resource}:read`;
  permissions.push({
    code,
    resource,
    action,
    scope: isOrg ? 'org' : 'environment',
    module,
    group_key: GROUPS[module] ?? 'other',
    name,
    description: (description ?? name).slice(0, 500),
    action_is_read: action === 'read',
    implies: IMPLIES[code] ?? (action === 'read' ? [] : [readCode]),
    is_sensitive: sensitive,
    is_channel_scoped: channel,
    requires_entitlement: ENTITLEMENT[module] ?? null,
    is_grantable_to_users: !NOT_GRANTABLE.has(code),
    sort: sort++,
  });
  for (const [key, on] of Object.entries(flags)) if (on) grants[key].push(code);
}

const known = new Set(permissions.map((p) => p.code));
for (const p of permissions) {
  // `<resource>:read` may not exist (e.g. a write-only resource): then nothing is implied.
  p.implies = p.implies.filter((code) => known.has(code));
  delete p.action_is_read;
}
if (new Set(permissions.map((p) => p.code)).size !== permissions.length) {
  throw new Error('duplicate permission code in the spec tables');
}

// `dashboard:read` is held by every org-level role (§11.2.3 note); Owner/Admin by super access.
for (const key of ['billing_manager', 'member']) {
  if (!grants[key].includes('dashboard:read')) grants[key].push('dashboard:read');
}
// Owner and Admin hold every environment code through `has_super_access`; only their org codes
// are stored.
for (const key of ['owner', 'admin']) {
  grants[key] = grants[key].filter((code) => code.startsWith('org.'));
}

const ROLE_DEFINITIONS = [
  ['owner', 'org', 'Owner', true],
  ['admin', 'org', 'Admin', true],
  ['billing_manager', 'org', 'Billing manager', false],
  ['developer', 'org', 'Developer', false],
  ['member', 'org', 'Member', false],
  ['store_admin', 'store', 'Store admin', false],
  ['catalog_manager', 'store', 'Catalog manager', false],
  ['order_manager', 'store', 'Order manager', false],
  ['marketing_manager', 'store', 'Marketing manager', false],
  ['customer_support', 'store', 'Customer support', false],
  ['read_only', 'store', 'Read-only', false],
].map(([key, level, name, superAccess]) => ({
  key,
  level,
  name,
  has_super_access: superAccess,
  permissions: grants[key],
}));

const header = `// GENERATED by scripts/generate-permission-catalog.mjs from spec/features/F02-organizations-rbac.md
// §11.2 (catalog) and §11.3 (system roles). Edit the spec, then regenerate; do not edit by hand.\n`;
const ts = `${header}
export type PermissionDefinition = {
  code: string;
  resource: string;
  action: string;
  scope: 'org' | 'environment';
  module: string;
  group_key: string;
  name: string;
  description: string;
  implies: readonly string[];
  is_sensitive: boolean;
  is_channel_scoped: boolean;
  requires_entitlement: string | null;
  is_grantable_to_users: boolean;
  sort: number;
};

export type SystemRoleDefinition = {
  key: string;
  level: 'org' | 'store';
  name: string;
  has_super_access: boolean;
  /** Codes as selected; implied codes are expanded at resolution time. */
  permissions: readonly string[];
};

export const PERMISSION_CATALOG: readonly PermissionDefinition[] = ${JSON.stringify(permissions, null, 2)};

/** Version of the seeded system role permission sets (\`role.system_version\`). */
export const SYSTEM_ROLE_VERSION = 1;

export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = ${JSON.stringify(ROLE_DEFINITIONS, null, 2)};
`;
writeFileSync('packages/contracts/src/permissions/catalog.generated.ts', ts);

if (process.argv.includes('--sql')) {
  const q = (v) => `'${String(v).replaceAll("'", "''")}'`;
  const arr = (a) => (a.length === 0 ? `'{}'` : `ARRAY[${a.map(q).join(', ')}]::text[]`);
  const rows = permissions.map(
    (p) =>
      `  (${[q(p.code), q(p.resource), q(p.action), q(p.scope), q(p.module), q(p.group_key), q(p.name), q(p.description), arr(p.implies), p.is_sensitive, p.is_channel_scoped, p.requires_entitlement ? q(p.requires_entitlement) : 'NULL', p.is_grantable_to_users, p.sort, q('1.0.0')].join(', ')})`,
  );
  const block = `INSERT INTO "permission" ("code", "resource", "action", "scope", "module", "group_key", "name", "description", "implies", "is_sensitive", "is_channel_scoped", "requires_entitlement", "is_grantable_to_users", "sort", "introduced_in_version") VALUES
${rows.join(',\n')};`;
  const file = 'packages/db/migrations/0017_permission_catalog_seed.sql';
  const current = readFileSync(file, 'utf8');
  const start = current.indexOf('-- BEGIN GENERATED\n') + '-- BEGIN GENERATED\n'.length;
  const end = current.indexOf('\n-- END GENERATED');
  writeFileSync(file, current.slice(0, start) + block + current.slice(end));
}
console.log(
  `${permissions.length} permissions`,
  Object.fromEntries(Object.entries(grants).map(([k, v]) => [k, v.length])),
);
