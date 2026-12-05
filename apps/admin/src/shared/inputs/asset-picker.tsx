import { assetFolderList, assetList, type Asset } from '@commerce/contracts';
import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../i18n';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog } from '../ui/dialog';
import { inputClass } from '../ui/input';
import { inputMessages } from './messages';
import { useDebounced } from './use-debounced';

type AssetKind = Asset['kind'];

type AssetPickerProps = {
  api: ApiClientOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the chosen assets; alt overrides are keyed by asset id when the host field supports them. */
  onConfirm: (assets: Asset[], altOverrides: Record<string, string>) => void;
  /** Kinds the host field accepts; the library is filtered to them. */
  acceptKinds?: readonly AssetKind[];
  /** Images narrower than this cannot be chosen ("Image must be at least 400 px wide"). */
  minWidth?: number;
  /** 1 (the default) picks one asset; more allows a multi-select up to this many. */
  max?: number;
  /** Lets the host field edit alt text for the chosen asset. */
  allowAltOverride?: boolean;
  /** The delivery URL of a preview; F09 delivery is not part of this slice, so the placeholder is the fallback. */
  previewUrl?: (asset: Asset) => string | undefined;
};

const KIND_FILTERS: { value: '' | AssetKind; message: typeof inputMessages.assetKindAll }[] = [
  { value: '', message: inputMessages.assetKindAll },
  { value: 'image', message: inputMessages.assetKindImage },
  { value: 'video', message: inputMessages.assetKindVideo },
  { value: 'document', message: inputMessages.assetKindDocument },
];

const PAGE_SIZE = 40;

/** Why an asset cannot be picked, or null. */
export function assetProblem(
  asset: Asset,
  rules: { acceptKinds?: readonly AssetKind[] | undefined; minWidth?: number | undefined },
): 'kind' | 'width' | null {
  if (rules.acceptKinds && !rules.acceptKinds.includes(asset.kind)) return 'kind';
  if (rules.minWidth !== undefined && asset.kind === 'image' && (asset.width ?? 0) < rules.minWidth)
    return 'width';
  return null;
}

/**
 * Library modal over the F09 data (F25 12.11): folder filter, search, kind filter, infinite
 * loading, single or multi selection with a maximum, alt override, and the host field's kind and
 * size rules enforced on selection. Uploading is added with the F09 upload sessions UI.
 */
export function AssetPicker(props: AssetPickerProps) {
  const t = useT();
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t(inputMessages.assetPickerTitle)}
      variant="large"
    >
      {/* Keyed on `open` so a reopened picker starts with no selection or search. */}
      {props.open ? <PickerBody {...props} /> : null}
    </Dialog>
  );
}

function PickerBody({
  api,
  onOpenChange,
  onConfirm,
  acceptKinds,
  minWidth,
  max = 1,
  allowAltOverride = false,
  previewUrl,
}: AssetPickerProps) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState<'' | AssetKind>(
    acceptKinds?.length === 1 ? (acceptKinds[0] ?? '') : '',
  );
  const [folder, setFolder] = useState('');
  const [selected, setSelected] = useState<Asset[]>([]);
  const [alts, setAlts] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const debounced = useDebounced(search.trim(), 250);

  const folders = useQuery(
    operationQueryOptions(api, assetFolderList, { first: 100, recursive: true }),
  );
  const filter = JSON.stringify({
    and: [{ status: { eq: 'ready' } }, ...(kind === '' ? [] : [{ kind: { eq: kind } }])],
  });
  const assets = useInfiniteQuery({
    queryKey: ['asset-picker', api, filter, debounced, folder],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        api,
        assetList,
        {
          first: PAGE_SIZE,
          filter,
          ...(debounced === '' ? {} : { search: debounced }),
          ...(folder === '' ? {} : { folder_id: folder, include_subfolders: true }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
  const items = assets.data?.pages.flatMap((page) => page.items) ?? [];
  const focused = selected[selected.length - 1];

  function toggle(asset: Asset) {
    const isSelected = selected.some((item) => item.id === asset.id);
    if (isSelected) {
      setSelected(selected.filter((item) => item.id !== asset.id));
      setNotice(null);
      return;
    }
    const problem = assetProblem(asset, { acceptKinds, minWidth });
    if (problem !== null) {
      setNotice(
        problem === 'kind'
          ? t(inputMessages.assetWrongKind)
          : t(inputMessages.assetTooSmall, { width: minWidth ?? 0 }),
      );
      return;
    }
    if (max === 1) setSelected([asset]);
    else if (selected.length >= max) setNotice(t(inputMessages.assetMax, { max }));
    else setSelected([...selected, asset]);
    if (max === 1 || selected.length < max) setNotice(null);
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <input
          type="search"
          aria-label={t(inputMessages.assetSearch)}
          placeholder={t(inputMessages.assetSearch)}
          className={cn(inputClass, 'max-w-60')}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
        <select
          aria-label={t(inputMessages.assetKind)}
          className={cn(inputClass, 'w-40')}
          value={kind}
          onChange={(event) => {
            setKind(event.target.value as '' | AssetKind);
          }}
        >
          {KIND_FILTERS.filter(
            (option) => option.value === '' || !acceptKinds || acceptKinds.includes(option.value),
          ).map((option) => (
            <option key={option.value} value={option.value}>
              {t(option.message)}
            </option>
          ))}
        </select>
        <select
          aria-label={t(inputMessages.assetFolder)}
          className={cn(inputClass, 'w-48')}
          value={folder}
          onChange={(event) => {
            setFolder(event.target.value);
          }}
        >
          <option value="">{t(inputMessages.assetFolderAll)}</option>
          {(folders.data?.items ?? []).map((item) => (
            <option key={item.id} value={item.id}>
              {item.path_names}
            </option>
          ))}
        </select>
      </div>
      <div className="flex min-h-0 gap-3">
        <div className="min-h-0 flex-1 overflow-auto">
          {items.length === 0 && !assets.isPending ? (
            <p className="text-muted-fg py-8 text-center text-sm">{t(inputMessages.assetEmpty)}</p>
          ) : (
            <ul
              aria-label={t(inputMessages.assetGrid)}
              className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2"
            >
              {items.map((asset) => {
                const isSelected = selected.some((item) => item.id === asset.id);
                const preview = previewUrl?.(asset) ?? asset.placeholder.lqip_data_uri ?? undefined;
                return (
                  <li key={asset.id}>
                    <button
                      type="button"
                      aria-pressed={isSelected}
                      className={cn(
                        'border-border hover:bg-subtle flex w-full flex-col gap-1 rounded-md border p-1.5 text-left',
                        isSelected && 'glow-selected border-accent',
                        assetProblem(asset, { acceptKinds, minWidth }) !== null && 'opacity-50',
                      )}
                      onClick={() => {
                        toggle(asset);
                      }}
                    >
                      <span className="bg-subtle flex aspect-square items-center justify-center overflow-hidden rounded">
                        {preview === undefined ? null : (
                          <img src={preview} alt="" className="size-full object-cover" />
                        )}
                      </span>
                      <span className="truncate text-xs">{asset.name}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {assets.hasNextPage ? (
            <div className="flex justify-center py-3">
              <Button
                disabled={assets.isFetchingNextPage}
                onClick={() => {
                  void assets.fetchNextPage();
                }}
              >
                {t(inputMessages.assetLoadMore)}
              </Button>
            </div>
          ) : null}
        </div>
        {focused ? (
          <aside
            aria-label={t(inputMessages.assetDetails)}
            className="flex w-52 flex-col gap-2 text-sm"
          >
            <p className="font-medium break-words">{focused.name}</p>
            <p className="text-muted-fg num text-xs">
              {focused.width !== null && focused.height !== null
                ? `${String(focused.width)} × ${String(focused.height)}`
                : (focused.mime_type ?? '')}
            </p>
            <p className="text-muted-fg text-xs">
              {t(inputMessages.assetUsage, { count: focused.usage_count })}
            </p>
            {allowAltOverride ? (
              <label className="flex flex-col gap-1 text-xs">
                {t(inputMessages.assetAlt)}
                <input
                  className={inputClass}
                  value={alts[focused.id] ?? focused.alt ?? ''}
                  onChange={(event) => {
                    setAlts({ ...alts, [focused.id]: event.target.value });
                  }}
                />
              </label>
            ) : null}
          </aside>
        ) : null}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-bad-fg min-h-4 text-xs">
          {notice}
        </p>
        <Button
          variant="primary"
          disabled={selected.length === 0}
          onClick={() => {
            const overrides = Object.fromEntries(
              selected.flatMap((asset) => {
                const override = alts[asset.id];
                return override === undefined ? [] : [[asset.id, override] as const];
              }),
            );
            onConfirm(selected, overrides);
            onOpenChange(false);
          }}
        >
          {t(inputMessages.assetChoose, { count: selected.length })}
        </Button>
      </div>
    </div>
  );
}
