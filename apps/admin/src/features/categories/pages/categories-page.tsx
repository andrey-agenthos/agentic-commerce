import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useRetained } from '../../../shared/hooks/use-retained';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyPanel,
  Input,
  PageHeader,
  cn,
} from '../../../shared/ui';
import { categoryQuery, categoryTreeQuery } from '../api/queries';
import { CategoryDetail } from '../components/category-detail';
import { CategoryForm } from '../components/category-form';
import { CategoryTree, type NodeAction } from '../components/category-tree';
import { DeleteDialog } from '../components/delete-dialog';
import { MoveDialog } from '../components/move-dialog';
import { useCategoryAccess, useTreeActions } from '../hooks/use-categories';
import { categoryMessages as m } from '../lib/messages';
import { allRows, ancestorsOf, searchRows, visibleRows } from '../lib/tree';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/categories/');

/** A tree up to this size starts open. */
const OPEN_UP_TO = 100;

type Task = { kind: 'move' | 'delete'; ids: readonly string[] };

/** F08 §12.1: the tree on the left, the chosen category on the right. */
export function CategoriesPage({ filters }: { filters: (id: string) => ReactNode }) {
  const t = useT();
  const format = useFormat();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { client, environmentId, canWrite, canDelete } = useCategoryAccess();
  const actions = useTreeActions();
  const { data: tree } = useSuspenseQuery(categoryTreeQuery(client, environmentId));
  const nodes = tree.items;
  const rows = allRows(nodes);
  const current = search.item === 'new' ? search.parent : search.item;
  const [toggled, setToggled] = useState<ReadonlySet<string>>(
    () =>
      new Set([
        ...(rows.length <= OPEN_UP_TO
          ? rows.filter(({ node }) => node.children.length > 0).map(({ node }) => node.id)
          : []),
        ...(current === undefined ? [] : ancestorsOf(rows, current)),
      ]),
  );
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [task, setTask] = useState<Task | null>(null);
  const query = search.q ?? '';
  const found = query.trim() === '' ? null : searchRows(rows, query);
  // While searching, the branches of the matches are open whatever the user opened before.
  const open = found ? new Set(found.rows.map(({ node }) => node.id)) : toggled;
  const shown = found ? found.rows : visibleRows(rows, toggled);
  const chosen = rows.filter(({ node }) => checked.has(node.id)).map(({ node }) => node.id);
  const nameOf = (id: string) => rows.find(({ node }) => node.id === id)?.node.name ?? id;

  const formTarget =
    !canWrite || search.item === undefined
      ? undefined
      : search.item === 'new'
        ? 'new'
        : search.edit === '1'
          ? search.item
          : undefined;
  const form = useRetained(formTarget);

  const go = (patch: Partial<typeof search>, replace = false) => {
    void navigate({ search: (previous) => ({ ...previous, ...patch }), replace });
  };
  const select = (id: string | undefined) => {
    go({ item: id, edit: undefined, parent: undefined });
  };
  const reveal = (id: string | null) => {
    if (id !== null) setToggled(new Set([...toggled, id, ...ancestorsOf(rows, id)]));
  };
  const act = (action: NodeAction, id: string) => {
    if (action === 'add') go({ item: 'new', parent: id, edit: undefined });
    else if (action === 'edit') go({ item: id, edit: '1', parent: undefined });
    else setTask({ kind: action, ids: [id] });
  };
  const create = () => {
    go({ item: 'new', parent: current, edit: undefined });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        title={t(m.title)}
        count={format.number(rows.length)}
        actions={
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" aria-label={t(m.tree.more)}>
                  <Ellipsis className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => {
                    setToggled(new Set(rows.map(({ node }) => node.id)));
                  }}
                >
                  {t(m.tree.expandAll)}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => {
                    setToggled(new Set());
                  }}
                >
                  {t(m.tree.collapseAll)}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {canWrite ? (
              <Button variant="primary" onClick={create}>
                {t(m.create)}
              </Button>
            ) : null}
          </>
        }
      />
      {rows.length === 0 ? (
        <EmptyPanel
          title={t(m.emptyTitle)}
          body={t(m.emptyBody)}
          actions={
            canWrite ? (
              <Button variant="primary" onClick={create}>
                {t(m.create)}
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            className={cn(
              'border-border flex w-full flex-col gap-2 overflow-y-auto p-3 md:w-[360px] md:shrink-0 md:border-r',
              current !== undefined && 'max-md:hidden',
            )}
          >
            <Input
              type="search"
              aria-label={t(m.tree.search)}
              placeholder={t(m.tree.search)}
              value={query}
              onChange={(event) => {
                go({ q: event.target.value === '' ? undefined : event.target.value }, true);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') go({ q: undefined }, true);
              }}
            />
            {chosen.length > 0 ? (
              <div
                role="toolbar"
                aria-label={t(m.bulk.label)}
                className="glow-bulk-bar bg-bg sticky top-0 z-10 flex flex-wrap items-center gap-1 rounded-md p-1.5 text-sm"
              >
                <span className="px-1">{t(m.bulk.count, { count: chosen.length })}</span>
                {canWrite ? (
                  <>
                    <Button
                      size="sm"
                      onClick={() => {
                        setTask({ kind: 'move', ids: chosen });
                      }}
                    >
                      {t(m.actions.move)}
                    </Button>
                    <Button size="sm" onClick={() => void actions.setVisible(chosen, true)}>
                      {t(m.bulk.show)}
                    </Button>
                    <Button size="sm" onClick={() => void actions.setVisible(chosen, false)}>
                      {t(m.bulk.hide)}
                    </Button>
                  </>
                ) : null}
                {canDelete ? (
                  <Button
                    size="sm"
                    variant="danger-outline"
                    onClick={() => {
                      setTask({ kind: 'delete', ids: chosen });
                    }}
                  >
                    {t(m.actions.delete)}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setChecked(new Set());
                  }}
                >
                  {t(m.bulk.clear)}
                </Button>
              </div>
            ) : null}
            {shown.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.tree.noMatch, { query: query.trim() })}</p>
            ) : (
              <CategoryTree
                nodes={nodes}
                rows={shown}
                matches={found?.matches ?? null}
                open={open}
                onToggle={(id, next) => {
                  setToggled((before) => {
                    const after = new Set(before);
                    if (next) after.add(id);
                    else after.delete(id);
                    return after;
                  });
                }}
                current={current}
                onSelect={select}
                checked={checked}
                onCheck={setChecked}
                canWrite={canWrite}
                canDelete={canDelete}
                onAction={act}
              />
            )}
            {canWrite ? <p className="text-muted-fg mt-2 text-xs">{t(m.tree.keys)}</p> : null}
          </div>
          <div
            className={cn(
              'min-w-0 flex-1 overflow-y-auto p-6',
              current === undefined && 'max-md:hidden',
            )}
          >
            {current === undefined ? (
              <p className="text-muted-fg text-sm">{t(m.tree.pick)}</p>
            ) : (
              <div className="flex max-w-4xl flex-col gap-4">
                <CategoryDetail
                  id={current}
                  tab={search.tab ?? 'general'}
                  onTab={(tab) => {
                    go({ tab: tab === 'general' ? undefined : tab });
                  }}
                  onSelect={select}
                  onAction={act}
                  nameOf={nameOf}
                  filters={filters}
                />
              </div>
            )}
          </div>
        </div>
      )}
      {form.value === undefined ? null : (
        <CategoryFormDialog
          key={form.gen}
          target={form.value}
          open={form.open}
          parent={
            search.parent === undefined ? null : { id: search.parent, label: nameOf(search.parent) }
          }
          onClose={() => {
            if (search.item === 'new') select(search.parent);
            else go({ edit: undefined });
          }}
          onCreated={(id, parentId) => {
            reveal(parentId);
            select(id);
          }}
        />
      )}
      {task?.kind === 'move' ? (
        <MoveDialog
          nodes={nodes}
          ids={task.ids}
          onClose={() => {
            setTask(null);
          }}
          onMoved={(parentId) => {
            setTask(null);
            setChecked(new Set());
            reveal(parentId);
          }}
        />
      ) : null}
      {task?.kind === 'delete' ? (
        <DeleteDialog
          nodes={nodes}
          ids={task.ids}
          onClose={() => {
            setTask(null);
          }}
          onDeleted={() => {
            setTask(null);
            setChecked(new Set());
          }}
          onDelete={(gone) => {
            if (current !== undefined && gone(current)) select(undefined);
          }}
        />
      ) : null}
    </div>
  );
}

/** The form of the URL's target; an edit waits for the category itself. */
function CategoryFormDialog({
  target,
  open,
  parent,
  onClose,
  onCreated,
}: {
  target: string;
  open: boolean;
  parent: { id: string; label: string } | null;
  onClose: () => void;
  onCreated: (id: string, parentId: string | null) => void;
}) {
  const { client, environmentId } = useCategoryAccess();
  const creating = target === 'new';
  const { data: category } = useQuery({
    ...categoryQuery(client, environmentId, creating ? '' : target),
    enabled: !creating,
  });
  if (!creating && !category) return null;
  return (
    <CategoryForm
      category={creating ? null : (category ?? null)}
      open={open}
      parent={parent}
      onClose={onClose}
      onCreated={(created) => {
        onCreated(created.id, created.parent?.id ?? null);
      }}
    />
  );
}
