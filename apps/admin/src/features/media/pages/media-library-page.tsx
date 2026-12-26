import { callOperation } from '@commerce/api-client';
import {
  ASSET_KINDS,
  assetEmptyTrash,
  assetMove,
  assetPurge,
  assetRestore,
  type Asset,
} from '@commerce/contracts';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ChevronDown, LayoutGrid, List, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useAccess } from '../../../shared/access';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyPanel,
  ErrorPanel,
  Input,
  PageHeader,
  Select,
  useFailureToast,
  useToast,
} from '../../../shared/ui';
import { usePreviews } from '../../../shared/uploads';
import { assetQuery, foldersQuery, libraryQuery, mediaSettingsQuery } from '../api/queries';
import { AssetDrawer } from '../components/asset-drawer';
import { AssetGrid } from '../components/asset-grid';
import { AssetTable } from '../components/asset-table';
import { MoveDialog, TagsDialog, useBulkVisibility } from '../components/bulk-dialogs';
import { DeleteDialog, refreshAssets } from '../components/delete-dialog';
import { FolderTree } from '../components/folder-tree';
import { UploadDialog } from '../components/upload-dialog';
import { UrlImportDialog } from '../components/url-import-dialog';
import { useMediaApi, useStoreBase } from '../hooks/use-media-api';
import {
  LIBRARY_SORTS,
  QUICK_FILTERS,
  folderTree,
  hasFilters,
  type MediaSearch,
} from '../lib/library';
import { mediaMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/media/');

type DialogState =
  | { kind: 'upload'; files: readonly File[] }
  | { kind: 'import_urls' }
  | { kind: 'move' }
  | { kind: 'tags'; mode: 'add' | 'remove' }
  | { kind: 'delete'; assets: readonly Asset[] }
  | { kind: 'purge' }
  | { kind: 'empty_trash' }
  | null;

const ALL_KINDS = '__all__';

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

/** `/media` (F09 §12.1): folder tree, asset browser and detail drawer. */
export function MediaLibraryPage() {
  const search = route.useSearch();
  // A new folder or filter starts with no selection (the body is keyed on them).
  return (
    <LibraryBody
      key={`${search.folder ?? ''}|${search.q ?? ''}|${search.quick ?? ''}|${search.kind ?? ''}`}
      search={search}
    />
  );
}

function LibraryBody({ search }: { search: MediaSearch }) {
  const t = useT();
  const toast = useToast();
  const failed = useFailureToast();
  const router = useRouter();
  const navigate = route.useNavigate();
  const api = useMediaApi();
  const base = useStoreBase();
  const access = useAccess();
  const queryClient = useQueryClient();
  const canWrite = access.can('assets:write');
  const canDelete = access.can('assets:delete');
  const trash = search.folder === 'trash';
  const searchRef = useRef<HTMLInputElement>(null);

  const folders = useQuery(foldersQuery(api));
  const settings = useQuery(mediaSettingsQuery(api));
  const library = useInfiniteQuery(libraryQuery(api, search));
  const assets = library.data?.pages.flatMap((page) => page.items) ?? [];
  const total = library.data?.pages[0]?.total_count ?? assets.length;
  const previews = usePreviews(api, assets);
  const tree = folderTree(folders.data?.items ?? []);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<DialogState>(null);
  const [query, setQuery] = useState(search.q ?? '');
  const visibility = useBulkVisibility(api);

  const focusedInList = assets.find((asset) => asset.id === search.asset);
  const focusedQuery = useQuery({
    ...assetQuery(api, search.asset ?? ''),
    enabled: search.asset !== undefined && focusedInList === undefined,
  });
  const focused = focusedInList ?? focusedQuery.data;
  const selectedAssets = assets.filter((asset) => selected.has(asset.id));
  const currentFolder =
    search.folder !== undefined && search.folder !== 'unfiled' && !trash ? search.folder : null;

  const setSearch = (patch: Partial<MediaSearch>) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }) });
  };
  const openDetail = (id: string) => {
    void router.navigate({ href: `${base}/media/${id}` });
  };
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  // A run over several files may have done some of them before it failed.
  const onError = async (error: unknown) => {
    failed(error);
    await refreshAssets(queryClient);
  };
  const move = useMutation({
    mutationFn: ({ folderId, ids }: { folderId: string | null; ids: string[] }) =>
      callOperation(api, assetMove, { ids: ids.slice(0, 100), folder_id: folderId }),
    onSuccess: async (answer) => {
      await refreshAssets(queryClient);
      const ok = answer.items.filter((item) => item.ok).length;
      toast.show({ message: t(m.bulkDone, { ok, failed: answer.items.length - ok }) });
    },
    onError,
  });
  const restore = useMutation({
    mutationFn: async (items: readonly Asset[]) => {
      for (const asset of items) await callOperation(api, assetRestore, { id: asset.id });
      return items;
    },
    onSuccess: async (items) => {
      await refreshAssets(queryClient);
      setSelected(new Set());
      const [first] = items;
      if (items.length === 1 && first) toast.show({ message: t(m.restored, { name: first.name }) });
      else toast.show({ message: t(m.bulkDone, { ok: items.length, failed: 0 }) });
    },
    onError,
  });
  const purge = useMutation({
    mutationFn: async (items: readonly Asset[]) => {
      for (const asset of items) await callOperation(api, assetPurge, { id: asset.id });
    },
    onSuccess: async () => {
      await refreshAssets(queryClient);
      setSelected(new Set());
    },
    onError,
  });
  const emptyTrash = useMutation({
    mutationFn: () => callOperation(api, assetEmptyTrash, {}),
    onSuccess: async () => {
      await refreshAssets(queryClient);
    },
    onError,
  });

  useEffect(() => {
    // Synchronizes with the document: the library's keyboard shortcuts (§12.1).
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
      if (event.key === '/') {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === 'u' && canWrite && !trash) {
        event.preventDefault();
        setDialog({ kind: 'upload', files: [] });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [canWrite, trash]);

  const onDropFiles = (event: DragEvent) => {
    if (!canWrite || trash || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    setDialog({ kind: 'upload', files: [...event.dataTransfer.files] });
  };

  const viewProps = {
    assets,
    previews,
    selected,
    focused: search.asset,
    onToggle: toggle,
    onFocus: (id: string) => {
      setSearch({ asset: id });
    },
    onOpen: openDetail,
    draggable: canWrite && !trash,
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={t(m.title)}
        actions={
          trash ? (
            canDelete ? (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setDialog({ kind: 'empty_trash' });
                }}
              >
                {t(m.emptyTrashAction)}
              </Button>
            ) : null
          ) : canWrite ? (
            <div className="flex">
              <Button
                variant="primary"
                className="rounded-r-none"
                onClick={() => {
                  setDialog({ kind: 'upload', files: [] });
                }}
              >
                <Upload className="size-4" />
                {t(m.upload)}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="primary"
                    size="icon"
                    className="border-inverse-fg/20 rounded-l-none border-l"
                    aria-label={t(m.uploadMore)}
                  >
                    <ChevronDown className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onSelect={() => {
                      setDialog({ kind: 'upload', files: [] });
                    }}
                  >
                    {t(m.uploadFiles)}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setDialog({ kind: 'import_urls' });
                    }}
                  >
                    {t(m.importUrls)}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : null
        }
      >
        <span className="text-muted-fg num text-sm">{t(m.count, { count: total })}</span>
      </PageHeader>
      <div className="flex min-h-0 flex-1">
        <aside className="border-border w-[16.25rem] shrink-0 overflow-auto border-r">
          <FolderTree
            api={api}
            tree={tree}
            current={search.folder}
            onSelect={(folder) => {
              setSearch({ folder, asset: undefined });
            }}
            canWrite={canWrite}
            canDelete={canDelete}
            onDropAssets={(folderId, ids) => {
              move.mutate({ folderId, ids });
            }}
          />
        </aside>
        <section
          aria-label={t(m.assets)}
          className="flex min-w-0 flex-1 flex-col"
          onDragOver={(event) => {
            if (canWrite && !trash && event.dataTransfer.types.includes('Files')) {
              event.preventDefault();
            }
          }}
          onDrop={onDropFiles}
        >
          <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <form
              role="search"
              onSubmit={(event) => {
                event.preventDefault();
                setSearch({ q: query.trim() === '' ? undefined : query.trim() });
              }}
            >
              <Input
                ref={searchRef}
                type="search"
                aria-label={t(m.search)}
                placeholder={t(m.search)}
                className="w-64"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                }}
              />
            </form>
            <div role="group" aria-label={t(m.quick.label)} className="flex flex-wrap gap-1">
              {QUICK_FILTERS.map((quick) => (
                <Button
                  key={quick}
                  size="sm"
                  variant={search.quick === quick ? 'primary' : 'secondary'}
                  aria-pressed={search.quick === quick}
                  onClick={() => {
                    setSearch({ quick: search.quick === quick ? undefined : quick });
                  }}
                >
                  {t(m.quick[quick])}
                </Button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Select
                aria-label={t(m.kindFilter)}
                className="w-36"
                value={search.kind ?? ALL_KINDS}
                onValueChange={(value) => {
                  setSearch({
                    kind: value === ALL_KINDS ? undefined : (value as MediaSearch['kind']),
                  });
                }}
                options={[
                  { value: ALL_KINDS, label: t(m.kindAll) },
                  ...ASSET_KINDS.map((kind) => ({ value: kind, label: t(m.kinds[kind]) })),
                ]}
              />
              <Select
                aria-label={t(m.sort)}
                className="w-40"
                value={search.sort ?? 'newest'}
                onValueChange={(value) => {
                  setSearch({ sort: value as MediaSearch['sort'] });
                }}
                options={LIBRARY_SORTS.map((sort) => ({ value: sort, label: t(m.sorts[sort]) }))}
              />
              <div role="group" aria-label={t(m.view)} className="flex">
                <Button
                  size="icon"
                  variant={search.view === 'list' ? 'ghost' : 'secondary'}
                  aria-label={t(m.viewGrid)}
                  aria-pressed={search.view !== 'list'}
                  onClick={() => {
                    setSearch({ view: undefined });
                  }}
                >
                  <LayoutGrid className="size-4" />
                </Button>
                <Button
                  size="icon"
                  variant={search.view === 'list' ? 'secondary' : 'ghost'}
                  aria-label={t(m.viewList)}
                  aria-pressed={search.view === 'list'}
                  onClick={() => {
                    setSearch({ view: 'list' });
                  }}
                >
                  <List className="size-4" />
                </Button>
              </div>
            </div>
          </div>
          {selected.size > 0 ? (
            <div
              role="toolbar"
              aria-label={t(m.selected, { count: selected.size })}
              className="bg-inverse-bg text-inverse-fg glow-bulk-bar mx-4 mt-2 flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-sm"
            >
              <span className="num font-medium">{t(m.selected, { count: selected.size })}</span>
              {trash ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canDelete}
                    onClick={() => {
                      restore.mutate(selectedAssets);
                    }}
                  >
                    {t(m.bulkRestore)}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!canDelete}
                    onClick={() => {
                      setDialog({ kind: 'purge' });
                    }}
                  >
                    {t(m.bulkPurge)}
                  </Button>
                </>
              ) : (
                <>
                  {canWrite ? (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDialog({ kind: 'move' });
                        }}
                      >
                        {t(m.bulkMove)}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDialog({ kind: 'tags', mode: 'add' });
                        }}
                      >
                        {t(m.bulkAddTags)}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setDialog({ kind: 'tags', mode: 'remove' });
                        }}
                      >
                        {t(m.bulkRemoveTags)}
                      </Button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="ghost">
                            {t(m.bulkVisibility)}
                            <ChevronDown className="size-3.5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          {(['public', 'private'] as const).map((value) => (
                            <DropdownMenuItem
                              key={value}
                              onSelect={() => {
                                visibility.mutate({ ids: [...selected], visibility: value });
                              }}
                            >
                              {t(m.visibility[value])}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  ) : null}
                  {canDelete ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-bulk-danger"
                      onClick={() => {
                        setDialog({ kind: 'delete', assets: selectedAssets });
                      }}
                    >
                      {t(m.bulkDelete)}
                    </Button>
                  ) : null}
                </>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => {
                  setSelected(new Set());
                }}
              >
                {t(m.clearSelection)}
              </Button>
            </div>
          ) : null}
          <div className="min-h-0 flex-1 overflow-auto">
            {library.isError ? (
              <ErrorPanel
                error={library.error}
                onRetry={() => {
                  void library.refetch();
                }}
              />
            ) : library.isPending ? null : assets.length === 0 ? (
              <EmptyState
                search={search}
                trashDays={settings.data?.trash_retention_days ?? 30}
                canWrite={canWrite}
                onUpload={() => {
                  setDialog({ kind: 'upload', files: [] });
                }}
                onClear={() => {
                  setQuery('');
                  setSearch({ q: undefined, quick: undefined, kind: undefined });
                }}
              />
            ) : search.view === 'list' ? (
              <AssetTable {...viewProps} />
            ) : (
              <AssetGrid {...viewProps} />
            )}
            {library.hasNextPage ? (
              <div className="flex justify-center py-4">
                <Button
                  disabled={library.isFetchingNextPage}
                  onClick={() => {
                    void library.fetchNextPage();
                  }}
                >
                  {t(m.loadMore)}
                </Button>
              </div>
            ) : null}
          </div>
        </section>
        {focused ? (
          <AssetDrawer
            api={api}
            asset={focused}
            preview={previews.get(focused.id)}
            canWrite={canWrite}
            canDelete={canDelete}
            onClose={() => {
              setSearch({ asset: undefined });
            }}
            onOpen={() => {
              openDetail(focused.id);
            }}
            onDelete={() => {
              setDialog({ kind: 'delete', assets: [focused] });
            }}
          />
        ) : null}
      </div>
      {dialog?.kind === 'upload' ? (
        <UploadDialog
          tree={tree}
          folderId={currentFolder}
          settings={settings.data}
          initialFiles={dialog.files}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'import_urls' ? (
        <UrlImportDialog
          tree={tree}
          folderId={currentFolder}
          onClose={() => {
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'move' ? (
        <MoveDialog
          api={api}
          ids={[...selected]}
          tree={tree}
          onClose={(done) => {
            setDialog(null);
            if (done) setSelected(new Set());
          }}
        />
      ) : null}
      {dialog?.kind === 'tags' ? (
        <TagsDialog
          api={api}
          ids={[...selected]}
          mode={dialog.mode}
          onClose={(done) => {
            setDialog(null);
            if (done) setSelected(new Set());
          }}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteDialog
          api={api}
          assets={dialog.assets}
          trashDays={settings.data?.trash_retention_days ?? 30}
          onClose={(done) => {
            setDialog(null);
            if (done) {
              setSelected(new Set());
              if (dialog.assets.some((asset) => asset.id === search.asset)) {
                setSearch({ asset: undefined });
              }
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        open={dialog?.kind === 'purge'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={
          selectedAssets.length === 1
            ? t(m.purgeTitle, { name: selectedAssets[0]?.name ?? '' })
            : t(m.bulkPurge)
        }
        body={t(m.purgeBody)}
        confirmLabel={t(m.bulkPurge)}
        destructive
        onConfirm={() => {
          purge.mutate(selectedAssets);
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === 'empty_trash'}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        title={t(m.emptyTrashTitle)}
        body={t(m.emptyTrashBody)}
        confirmLabel={t(m.emptyTrashAction)}
        destructive
        onConfirm={() => {
          emptyTrash.mutate();
        }}
      />
    </div>
  );
}

function EmptyState({
  search,
  trashDays,
  canWrite,
  onUpload,
  onClear,
}: {
  search: MediaSearch;
  trashDays: number;
  canWrite: boolean;
  onUpload: () => void;
  onClear: () => void;
}) {
  const t = useT();
  if (search.folder === 'trash') {
    return <EmptyPanel title={t(m.emptyTrash, { days: trashDays })} />;
  }
  if (hasFilters(search)) {
    return (
      <EmptyPanel
        title={t(m.emptyResults)}
        actions={<Button onClick={onClear}>{t(m.clearFilters)}</Button>}
      />
    );
  }
  if (search.folder !== undefined) return <EmptyPanel title={t(m.emptyFolder)} />;
  return (
    <EmptyPanel
      title={t(m.emptyLibraryTitle)}
      body={t(m.emptyLibraryBody)}
      actions={
        canWrite ? (
          <Button variant="primary" onClick={onUpload}>
            {t(m.uploadFiles)}
          </Button>
        ) : null
      }
    />
  );
}
