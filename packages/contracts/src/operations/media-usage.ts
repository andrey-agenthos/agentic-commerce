// F09 media library, slice F09.5 (usage index & safe delete): `asset.delete`, `asset.bulk_delete`,
// `asset.restore`, `asset.purge`, `asset.empty_trash`, `asset.usages` and the events `asset.deleted`,
// `asset.restored`, `asset.purged`. The usage-maintenance contract for other modules
// (`asset_usage.sync`, `remove_entity`, detach and `list_asset_refs` handlers) is a code library in
// apps/api/src/media/usages.ts, not an operation.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { AssetSchema, BulkItemResultSchema, SAMPLE_ASSET } from './media.js';
import { registry } from './registry.js';

const AssetRef = z.string().regex(/^ast_[0-9A-Za-z]{22}$/);
const OnUsage = z.enum(['block', 'detach']);

/** Entity types that may hold usages (§8.9.1). Modules register more in code. */
export const AssetUsageSchema = z.object({
  id: z.uuid(),
  entity_type: z.string(),
  /** The referencing entity, prefixed when its type has a public prefix, else the raw uuid. */
  entity_id: z.string(),
  entity_label: z.string().nullable(),
  field: z.string(),
  locale: z.string().nullable(),
  sub_ref: z.string().nullable(),
  is_storefront_visible: z.boolean(),
  detachable: z.boolean(),
  url_in_dashboard: z.string().nullable(),
  created_at: z.iso.datetime(),
});
export type AssetUsage = z.infer<typeof AssetUsageSchema>;

export const assetDelete = registry.define({
  name: 'asset.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Move an asset to the trash',
  summary:
    'Trashes an asset. An asset in use is refused with `DEPENDENCY` (up to 50 usages in `details.usages`) under `on_usage` `block`; under `detach` every usage is removed through its owning module first, and the call fails with `DETACH_INCOMPLETE` (nothing changes) when a usage cannot be detached. `on_usage` defaults to the environment’s delete policy. The asset stays restorable until `purge_after`.',
  input: z.object({ id: AssetRef, on_usage: OnUsage.optional() }),
  output: z.object({
    status: z.enum(['trashed', 'detaching']),
    job_id: z.string().nullable(),
    detached_usages: z.number().int(),
  }),
  permissions: ['assets:delete'],
  destructive: true,
});

export const assetBulkDelete = registry.define({
  name: 'asset.bulk_delete',
  surface: 'admin',
  kind: 'action',
  title: 'Trash many assets',
  summary:
    'Trashes up to 100 assets under one `on_usage` policy. Each asset succeeds or fails on its own.',
  input: z.object({ ids: z.array(AssetRef).min(1).max(100), on_usage: OnUsage.optional() }),
  output: z.object({ items: z.array(BulkItemResultSchema) }),
  permissions: ['assets:delete'],
  destructive: true,
  bulk: true,
  http: { path: '/asset/bulk-delete' },
});

export const assetRestore = registry.define({
  name: 'asset.restore',
  surface: 'admin',
  kind: 'action',
  title: 'Restore an asset from the trash',
  summary:
    'Brings a trashed asset back before it is purged. A folder that no longer exists sends it to the library root.',
  input: z.object({ id: AssetRef }),
  output: AssetSchema,
  permissions: ['assets:delete'],
  http: { path: '/asset/{id}/restore' },
});

export const assetPurge = registry.define({
  name: 'asset.purge',
  surface: 'admin',
  kind: 'action',
  title: 'Permanently delete a trashed asset',
  summary:
    'Deletes a trashed asset for good: versions, renditions, translations, tags and stored objects. Refused with `DEPENDENCY` when a usage exists and with `STATE_TRANSITION` when the asset is not in the trash.',
  input: z.object({ id: AssetRef }),
  output: z.object({ purged: z.literal(true), bytes_freed: z.number().int() }),
  permissions: ['assets:delete'],
  destructive: true,
  http: { path: '/asset/{id}/purge' },
});

export const assetEmptyTrash = registry.define({
  name: 'asset.empty_trash',
  surface: 'admin',
  kind: 'action',
  title: 'Empty the trash',
  summary:
    'Permanently deletes up to 500 trashed assets without usages per call; `remaining` says how many are left.',
  input: z.object({}),
  output: z.object({
    purged: z.number().int(),
    remaining: z.number().int(),
    job_id: z.string().nullable(),
  }),
  permissions: ['assets:delete'],
  destructive: true,
  http: { path: '/asset/empty-trash' },
});

export const assetUsages = registry.define({
  name: 'asset.usages',
  surface: 'admin',
  kind: 'read_action',
  title: 'List where an asset is used',
  summary:
    'Lists the references to an asset, oldest first. `after` is the `id` of the last usage of the previous page.',
  input: z.object({
    id: AssetRef,
    first: z.number().int().min(1).max(100).default(50),
    after: z.uuid().optional(),
  }),
  output: z.object({
    items: z.array(AssetUsageSchema),
    total: z.number().int(),
    next_after: z.uuid().nullable(),
  }),
  permissions: ['assets:read'],
  http: { method: 'POST', path: '/asset/{id}/usages' },
});

export const assetDeleted = eventRegistry.define({
  type: 'asset.deleted',
  emitterModule: 'F09',
  subjectType: 'asset',
  description:
    'An asset was moved to the trash. `detached_usages` counts the references removed on the way.',
  data: z.object({ asset_id: AssetRef, kind: z.string(), detached_usages: z.number().int() }),
  sample: { asset_id: 'ast_0000000000000000000000', kind: 'image', detached_usages: 0 },
  requiredPermission: 'assets:read',
});

export const assetRestored = eventRegistry.define({
  type: 'asset.restored',
  emitterModule: 'F09',
  subjectType: 'asset',
  description: 'A trashed asset was restored.',
  data: AssetSchema,
  sample: SAMPLE_ASSET,
  requiredPermission: 'assets:read',
});

export const assetPurged = eventRegistry.define({
  type: 'asset.purged',
  emitterModule: 'F09',
  subjectType: 'asset',
  description: 'An asset was deleted permanently, with its files.',
  data: z.object({ asset_id: AssetRef, kind: z.string(), bytes_freed: z.number().int() }),
  sample: { asset_id: 'ast_0000000000000000000000', kind: 'image', bytes_freed: 120000 },
  requiredPermission: 'assets:read',
});
