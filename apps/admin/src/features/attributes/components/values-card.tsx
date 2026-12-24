'use no memo';
import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeValueArchive,
  attributeValueBulkCreate,
  attributeValueCreate,
  attributeValueFindDuplicates,
  attributeValueList,
  attributeValueReorder,
  attributeValueUnarchive,
  attributeValueUpdate,
  type Attribute,
  type AttributeValue,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Ellipsis, Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ColorPicker,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  isHex,
  StatusBadge,
  Switch,
  useToast,
} from '../../../shared/ui';
import { isChoiceType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';
import { BulkAddDialog } from './bulk-add-dialog';
import { errorText } from './impact';
import { MergeDialog, ValueDeleteDialog } from './value-dialogs';

const ROW_HEIGHT = 44;
/** Puts the caret in an input that appears on a click (a new row, a rename). */
const focusOnMount = (element: HTMLInputElement | null) => {
  element?.focus();
};
/** Above this many loaded rows only a window of them is in the DOM (FE-72, AC-F06-53). */
const VIRTUALIZE_AFTER = 100;
const SEARCH_DELAY_MS = 250;

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  attribute: Attribute;
  canWrite: boolean;
  canDelete: boolean;
  /** A value change raises the attribute's version: the form takes the new one as its base. */
  onChanged: () => Promise<void>;
};

type Duplicates = Awaited<ReturnType<typeof findDuplicates>>;
const findDuplicates = (client: ApiClientOptions, attribute: string) =>
  callOperation(client, attributeValueFindDuplicates, { attribute });

/**
 * The Values card of §12.3.2: virtualized table, inline add and edit, order, bulk add, merge and
 * delete. Values are saved at once, each by its own operation; the form around the card is not.
 */
export function ValuesCard({
  client,
  environmentId,
  attribute,
  canWrite,
  canDelete,
  onChanged,
}: Props) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState(false);
  const debounced = useDebounced(search.trim(), SEARCH_DELAY_MS);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<{ id: string; name: string; hex: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newHex, setNewHex] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [merge, setMerge] = useState<readonly AttributeValue[] | null>(null);
  const [removing, setRemoving] = useState<AttributeValue | null>(null);
  const [duplicates, setDuplicates] = useState<Duplicates | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const scoped = { ...client, environmentId };
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const query = useInfiniteQuery({
    queryKey: [attributeValueList.name, environmentId, attribute.id, debounced, archived],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        scoped,
        attributeValueList,
        {
          attribute: attribute.id,
          first: 100,
          include_total: true,
          ...(pageParam ? { after: pageParam } : {}),
          ...(debounced !== '' ? { search: debounced } : {}),
          ...(archived ? {} : { filter: { is_archived: { eq: false } } }),
        },
        { signal },
      ),
    getNextPageParam: (page) =>
      page.page_info.has_next_page ? page.page_info.end_cursor : undefined,
  });
  const rows = query.data?.pages.flatMap((page) => page.items) ?? [];
  const total = query.data?.pages[0]?.total_count ?? rows.length;
  const type = attribute.input_type;
  const predefined = isChoiceType(type);
  const swatch = type === 'swatch';
  const editable = canWrite && predefined;
  // A row's index is its stored position only while every value is listed (§12.3.2).
  const orderable =
    editable &&
    attribute.value_sort === 'manual' &&
    debounced === '' &&
    total === attribute.value_count;

  const refresh = async () => {
    setSelected(new Set());
    await queryClient.invalidateQueries({ queryKey: [attributeValueList.name] });
    await onChanged();
  };
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    setProblem(null);
    try {
      await action();
      await refresh();
      return true;
    } catch (caught) {
      setProblem(errorText(caught, fallback));
      return false;
    }
  };

  const add = async () => {
    const name = newName.trim();
    if (name === '') return;
    const ok = await run(
      () =>
        callOperation(scoped, attributeValueCreate, {
          attribute: attribute.id,
          name,
          ...(swatch && newHex.trim() !== '' ? { swatch_hex: newHex.trim() } : {}),
        }),
      t(m.values.addFailed),
    );
    // Rapid entry: the next blank row stays open.
    if (ok) {
      setNewName('');
      setNewHex('');
    }
  };
  const saveEdit = async (value: AttributeValue) => {
    if (!editing) return;
    const name = editing.name.trim();
    const renamed = name !== '' && name !== value.name;
    const recolored = swatch && isHex(editing.hex) && editing.hex !== (value.swatch?.hex ?? '');
    if (!renamed && !recolored) {
      setEditing(null);
      return;
    }
    const ok = await run(
      () =>
        callOperation(scoped, attributeValueUpdate, {
          id: value.id,
          attribute: attribute.id,
          ...(renamed ? { name } : {}),
          ...(recolored ? { swatch_hex: editing.hex } : {}),
        }),
      t(m.values.nameTaken),
    );
    if (ok) setEditing(null);
  };
  const move = (row: AttributeValue, position: number) => {
    void run(
      () =>
        callOperation(scoped, attributeValueReorder, {
          attribute: attribute.id,
          moves: [{ id: row.id, position }],
        }),
      t(m.impact.applyFailed),
    );
  };
  const setArchivedFor = (ids: readonly string[], archive: boolean) =>
    run(
      () =>
        callOperation(scoped, archive ? attributeValueArchive : attributeValueUnarchive, {
          attribute: attribute.id,
          ids: [...ids],
        }),
      t(m.impact.applyFailed),
    );

  const virtualize = rows.length > VIRTUALIZE_AFTER;
  // eslint-disable-next-line react-hooks/incompatible-library -- FE-70: TanStack Virtual's instance is not memoizable; the file opts out of the compiler
  const virtualizer = useVirtualizer({
    count: virtualize ? rows.length : 0,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
  });
  const items = virtualize
    ? virtualizer.getVirtualItems()
    : rows.map((_, index) => ({ index, start: 0, end: 0 }));
  const padTop = virtualize ? (items[0]?.start ?? 0) : 0;
  const padBottom = virtualize ? virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0) : 0;
  const onScroll = () => {
    const element = scroller.current;
    if (!element || !query.hasNextPage || query.isFetchingNextPage) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight < ROW_HEIGHT * 10) {
      void query.fetchNextPage();
    }
  };

  const chosen = rows.filter((row) => selected.has(row.id));
  const columns = (swatch ? 1 : 0) + 6;

  return (
    <Card
      title={t(m.cards.values)}
      actions={
        editable ? (
          <span className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void findDuplicates(scoped, attribute.id).then(setDuplicates);
              }}
            >
              {t(m.values.duplicates)}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setBulkOpen(true);
              }}
            >
              {t(m.values.bulkAdd)}
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setAdding(true);
              }}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t(m.values.add)}
            </Button>
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-3">
        <Input
          className="max-w-xs"
          aria-label={t(m.values.search)}
          placeholder={t(m.values.search)}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
          onKeyDown={(event) => {
            // The card stands in the attribute's form: Enter here must not save it.
            if (event.key === 'Enter') event.preventDefault();
          }}
        />
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={archived}
            onCheckedChange={setArchived}
            aria-label={t(m.values.showArchived)}
          />
          {t(m.values.showArchived)}
        </label>
      </div>
      {type === 'boolean' ? (
        <p className="text-muted-fg text-sm">{t(m.values.booleanNote)}</p>
      ) : null}
      {type === 'reference' || type === 'multi_reference' ? (
        <p className="text-muted-fg text-sm">{t(m.values.referenceNote)}</p>
      ) : null}
      {query.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.values.loadFailed)}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {chosen.length > 0 && editable ? (
        <div className="glow-bulk-bar bg-panel flex items-center gap-2 rounded-md px-3 py-2 text-sm">
          <span>{t(m.values.selected, { count: chosen.length })}</span>
          <Button
            size="sm"
            onClick={() => {
              void setArchivedFor(
                chosen.map((row) => row.id),
                true,
              );
            }}
          >
            {t(m.values.archive)}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              void setArchivedFor(
                chosen.map((row) => row.id),
                false,
              );
            }}
          >
            {t(m.values.unarchive)}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setMerge(chosen);
            }}
          >
            {t(m.values.mergeInto)}
          </Button>
        </div>
      ) : null}
      <div
        ref={scroller}
        onScroll={onScroll}
        className="border-border max-h-96 overflow-auto rounded-md border"
        data-testid="values-scroller"
      >
        <table className="w-full text-sm">
          <thead className="bg-subtle sticky top-0 text-left">
            <tr>
              <th className="w-10 p-2" />
              {swatch ? <th className="p-2">{t(m.values.swatch)}</th> : null}
              <th className="p-2">{t(m.values.name)}</th>
              <th className="p-2">{t(m.values.slug)}</th>
              <th className="p-2">{t(m.values.usedBy)}</th>
              <th className="p-2">{t(m.values.status)}</th>
              <th className="w-10 p-2">
                <span className="sr-only">{t(m.values.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {adding && editable ? (
              <tr className="border-border border-b">
                <td />
                {swatch ? (
                  <td className="p-2">
                    <ColorPicker
                      className="w-36 shrink-0"
                      label={t(m.values.newColor)}
                      aria-label={t(m.values.newColor)}
                      value={newHex}
                      onChange={setNewHex}
                    />
                  </td>
                ) : null}
                <td className="p-2" colSpan={2}>
                  <Input
                    ref={focusOnMount}
                    data-keeps-escape
                    aria-label={t(m.values.newName)}
                    value={newName}
                    onChange={(event) => {
                      setNewName(event.target.value);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        void add();
                      }
                      if (event.key === 'Escape') setAdding(false);
                    }}
                  />
                </td>
                <td className="p-2" colSpan={3}>
                  <span className="flex gap-1">
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        void add();
                      }}
                    >
                      {t(m.values.save)}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setAdding(false);
                      }}
                    >
                      {t(m.values.cancel)}
                    </Button>
                  </span>
                </td>
              </tr>
            ) : null}
            {padTop > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={columns} style={{ height: padTop }} />
              </tr>
            ) : null}
            {items.map((item) => {
              const row = rows[item.index];
              if (!row) return null;
              const draft = editing?.id === row.id ? editing : null;
              const startEdit = () => {
                setEditing({ id: row.id, name: row.name, hex: row.swatch?.hex ?? '' });
              };
              return (
                <tr key={row.id} className="border-border border-b" style={{ height: ROW_HEIGHT }}>
                  <td className="p-2">
                    {editable ? (
                      <Checkbox
                        aria-label={t(m.values.select, { name: row.name })}
                        checked={selected.has(row.id)}
                        onCheckedChange={(checked) => {
                          const next = new Set(selected);
                          if (checked) next.add(row.id);
                          else next.delete(row.id);
                          setSelected(next);
                        }}
                      />
                    ) : null}
                  </td>
                  {swatch ? (
                    <td className="p-2">
                      {draft ? (
                        <ColorPicker
                          className="w-36 shrink-0"
                          label={t(m.values.editColor, { name: row.name })}
                          aria-label={t(m.values.editColor, { name: row.name })}
                          value={draft.hex}
                          onChange={(hex) => {
                            setEditing({ ...draft, hex });
                          }}
                        />
                      ) : (
                        <span
                          className="border-border inline-block size-6 rounded border"
                          style={{ background: row.swatch?.hex ?? 'transparent' }}
                        />
                      )}
                    </td>
                  ) : null}
                  <td className="p-2">
                    {draft ? (
                      <span className="flex items-center gap-1">
                        <Input
                          ref={focusOnMount}
                          data-keeps-escape
                          aria-label={t(m.values.edit, { name: row.name })}
                          value={draft.name}
                          onChange={(event) => {
                            setEditing({ ...draft, name: event.target.value });
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault();
                              void saveEdit(row);
                            }
                            if (event.key === 'Escape') setEditing(null);
                          }}
                        />
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            void saveEdit(row);
                          }}
                        >
                          {t(m.values.save)}
                        </Button>
                      </span>
                    ) : editable ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t(m.values.edit, { name: row.name })}
                        onClick={startEdit}
                      >
                        {row.name}
                      </Button>
                    ) : (
                      row.name
                    )}
                  </td>
                  <td className="num text-muted-fg p-2 font-mono">{row.slug ?? ''}</td>
                  <td className="num p-2">{t(m.values.usedByRow, { count: row.usage_count })}</td>
                  <td className="p-2">
                    {row.is_archived ? (
                      <StatusBadge tone="neutral">{t(m.values.archived)}</StatusBadge>
                    ) : null}
                  </td>
                  <td className="p-2">
                    {editable ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            aria-label={t(m.values.rowMenu, { name: row.name })}
                          >
                            <Ellipsis aria-hidden="true" className="size-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={startEdit}>
                            {t(m.values.editAction)}
                          </DropdownMenuItem>
                          {orderable ? (
                            <>
                              <DropdownMenuItem
                                disabled={item.index === 0}
                                onSelect={() => {
                                  move(row, item.index - 1);
                                }}
                              >
                                {t(m.values.moveUp)}
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                disabled={item.index === rows.length - 1}
                                onSelect={() => {
                                  move(row, item.index + 1);
                                }}
                              >
                                {t(m.values.moveDown)}
                              </DropdownMenuItem>
                            </>
                          ) : null}
                          <DropdownMenuItem
                            onSelect={() => {
                              void setArchivedFor([row.id], !row.is_archived);
                            }}
                          >
                            {t(row.is_archived ? m.values.unarchive : m.values.archive)}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onSelect={() => {
                              setMerge([row]);
                            }}
                          >
                            {t(m.values.mergeInto)}
                          </DropdownMenuItem>
                          {canDelete ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                destructive
                                onSelect={() => {
                                  setRemoving(row);
                                }}
                              >
                                {t(m.values.delete)}
                              </DropdownMenuItem>
                            </>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </td>
                </tr>
              );
            })}
            {padBottom > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={columns} style={{ height: padBottom }} />
              </tr>
            ) : null}
            {rows.length === 0 && query.isSuccess ? (
              <tr>
                <td colSpan={columns} className="text-muted-fg p-4">
                  {t(m.values.empty)}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="text-muted-fg flex items-center gap-3 text-xs">
        <span className="num">{t(m.values.loadedOf, { loaded: rows.length, total })}</span>
        {query.hasNextPage ? (
          <Button
            size="sm"
            disabled={query.isFetchingNextPage}
            onClick={() => {
              void query.fetchNextPage();
            }}
          >
            {t(m.values.loadMore)}
          </Button>
        ) : null}
      </div>
      <BulkAddDialog
        swatch={swatch}
        existing={new Set(rows.map((row) => row.name.toLowerCase()))}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onAdd={async (items) => {
          const result = await callOperation(scoped, attributeValueBulkCreate, {
            attribute: attribute.id,
            skip_existing: true,
            items,
          });
          toast.show({
            message: t(m.bulkAddDialog.done, {
              added: result.created.length,
              skipped: result.skipped.length,
            }),
          });
          await refresh();
        }}
      />
      {merge ? (
        <MergeDialog
          key={merge.map((value) => value.id).join(',')}
          client={scoped}
          attribute={attribute.id}
          values={rows}
          sources={merge}
          open
          onOpenChange={() => {
            setMerge(null);
          }}
          onChanged={() => {
            void refresh();
          }}
        />
      ) : null}
      {removing ? (
        <ValueDeleteDialog
          key={removing.id}
          client={scoped}
          attribute={attribute.id}
          values={rows}
          value={removing}
          open
          onOpenChange={() => {
            setRemoving(null);
          }}
          onChanged={() => {
            void refresh();
          }}
        />
      ) : null}
      <Dialog
        open={duplicates !== null}
        onOpenChange={() => {
          setDuplicates(null);
        }}
        title={t(m.values.duplicatesTitle)}
      >
        {duplicates && duplicates.groups.length === 0 ? (
          <p className="text-sm">{t(m.values.noneFound)}</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {duplicates?.groups.map((group) => (
              <li
                key={group.values.map((value) => value.id).join(',')}
                className="flex items-center gap-2"
              >
                <span>
                  {t(m.values.duplicateGroup, {
                    names: group.values.map((value) => value.name).join(', '),
                  })}
                </span>
                <Button
                  size="sm"
                  onClick={() => {
                    const sources = rows.filter(
                      (row) =>
                        group.values.some((value) => value.id === row.id) &&
                        row.id !== group.suggested_target,
                    );
                    setDuplicates(null);
                    if (sources.length > 0) setMerge(sources);
                  }}
                >
                  {t(m.values.mergeGroup)}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </Card>
  );
}
