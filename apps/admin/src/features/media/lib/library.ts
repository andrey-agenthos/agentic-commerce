import { ASSET_KINDS, type Asset, type AssetFolder, type assetList } from '@commerce/contracts';
import { z as zod } from 'zod';

export const QUICK_FILTERS = [
  'missing_alt',
  'unused',
  'large',
  'expiring',
  'failed',
  'videos',
  'recent',
] as const;
export type QuickFilter = (typeof QUICK_FILTERS)[number];

export const LIBRARY_SORTS = [
  'newest',
  'oldest',
  'name',
  'largest',
  'mostUsed',
  'updated',
] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

/** URL state of `/media` (F09 §12.1): folder, search, view, sort, filters and the drawer. */
export const mediaSearchSchema = zod.object({
  /** `unfiled`, `trash` or a folder id; absent is "All media". */
  folder: zod.string().optional(),
  q: zod.string().optional(),
  view: zod.enum(['grid', 'list']).optional(),
  sort: zod.enum(LIBRARY_SORTS).optional(),
  quick: zod.enum(QUICK_FILTERS).optional(),
  kind: zod.enum(ASSET_KINDS).optional(),
  /** The asset shown in the detail drawer. */
  asset: zod.string().optional(),
});
export type MediaSearch = zod.infer<typeof mediaSearchSchema>;

export const DETAIL_TABS = ['preview', 'translations', 'usage', 'versions', 'rights'] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
export const assetDetailSearchSchema = zod.object({ tab: zod.enum(DETAIL_TABS).optional() });

export const PAGE_SIZE = 60;
const LARGE_BYTES = 5 * 1024 * 1024;

const SORT_KEYS: Record<LibrarySort, { field: string; direction: 'asc' | 'desc' }> = {
  newest: { field: 'created_at', direction: 'desc' },
  oldest: { field: 'created_at', direction: 'asc' },
  name: { field: 'name', direction: 'asc' },
  largest: { field: 'bytes', direction: 'desc' },
  mostUsed: { field: 'usage_count', direction: 'desc' },
  updated: { field: 'updated_at', direction: 'desc' },
};

type ListInput = zod.input<(typeof assetList)['input']>;

/** The `asset.list` input of the library's URL state (§9.2.1 through F04's predicate grammar). */
export function libraryInput(search: MediaSearch): ListInput {
  const predicates: Record<string, unknown>[] = [];
  if (search.kind !== undefined) predicates.push({ kind: { eq: search.kind } });
  const input: ListInput = {};
  switch (search.quick) {
    case 'missing_alt':
      input.missing_alt = true;
      break;
    case 'unused':
      input.is_used = false;
      break;
    case 'large':
      predicates.push({ kind: { eq: 'image' } }, { bytes: { gt: LARGE_BYTES } });
      break;
    case 'expiring':
      predicates.push({ license_status: { in: ['expiring', 'expired'] } });
      break;
    case 'failed':
      predicates.push({ status: { in: ['failed', 'quarantined'] } });
      break;
    case 'videos':
      predicates.push({ kind: { in: ['video', 'external_video'] } });
      break;
    case 'recent':
    case undefined:
      break;
  }
  if (search.folder === 'trash') input.only_trashed = true;
  else if (search.folder === 'unfiled') input.folder_id = 'root';
  else if (search.folder !== undefined) input.folder_id = search.folder;
  const q = search.q?.trim() ?? '';
  if (q !== '') input.search = q;
  const sort =
    search.quick === 'recent'
      ? SORT_KEYS.newest
      : q !== '' && search.sort === undefined
        ? { field: 'relevance', direction: 'desc' as const }
        : SORT_KEYS[search.sort ?? 'newest'];
  input.sort = JSON.stringify([sort]);
  if (predicates.length === 1) input.filter = JSON.stringify(predicates[0]);
  if (predicates.length > 1) input.filter = JSON.stringify({ and: predicates });
  return input;
}

export function hasFilters(search: MediaSearch): boolean {
  return search.quick !== undefined || search.kind !== undefined || (search.q ?? '').trim() !== '';
}

export type FolderNode = AssetFolder & { children: FolderNode[] };

/** The flat `asset_folder.list` (recursive) as a tree, user folders and system folders apart. */
export function folderTree(folders: readonly AssetFolder[]): {
  user: FolderNode[];
  system: FolderNode[];
} {
  const nodes = new Map<string, FolderNode>(
    folders.map((folder) => [folder.id, { ...folder, children: [] }]),
  );
  const roots: FolderNode[] = [];
  for (const node of nodes.values()) {
    const parent = node.parent_id === null ? undefined : nodes.get(node.parent_id);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const order = (list: FolderNode[]) => {
    list.sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
    for (const node of list) order(node.children);
  };
  order(roots);
  return {
    user: roots.filter((node) => !node.is_system),
    system: roots.filter((node) => node.is_system),
  };
}

/** `1:24` for a duration in milliseconds. */
export function clockDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${String(minutes)}:${seconds}`;
}

/** Images and spins without alt text (an empty alt is a decorative image, BR-F09-82). */
export function missingAlt(asset: Asset): boolean {
  return (asset.kind === 'image' || asset.kind === 'spin_360') && asset.alt === null;
}
