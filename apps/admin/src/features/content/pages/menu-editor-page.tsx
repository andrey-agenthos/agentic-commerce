import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  MENU_LINK_TYPE_VALUES,
  MENU_PLACEMENT_VALUES,
  menuCreate,
  menuDelete,
  menuReplaceTree,
  menuUpdate,
  type Menu,
  type MenuLinkType,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ChevronDown, ChevronUp, IndentDecrease, IndentIncrease, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
  useToast,
} from '../../../shared/ui';
import { menuQuery } from '../api/queries';
import {
  indent,
  move,
  newKey,
  outdent,
  remove,
  rowsFromTree,
  treeFromRows,
  type MenuRow,
} from '../lib/menu-tree';
import { contentMessages as m } from '../lib/messages';
import { targetSearch } from '../lib/target-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/menus/$menuId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/menus/$menuId` (`new` creates): the menu editor (F21 §12.6, MVP part). */
export function MenuEditorPage() {
  const router = useRouter();
  const { menuId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = menuId === 'new';
  const { data: menu } = useQuery({
    ...menuQuery(api, environmentId, creating ? '' : menuId),
    enabled: !creating,
  });
  if (!creating && !menu) return null;
  return <MenuEditor key={menu?.version ?? 'new'} menu={creating ? null : (menu ?? null)} />;
}

function MenuEditor({ menu }: { menu: Menu | null }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(context.permissions, 'menus:write');
  const canDelete = can(context.permissions, 'menus:delete');
  const [name, setName] = useState(menu?.name ?? '');
  const [slug, setSlug] = useState(menu?.slug ?? '');
  const [placement, setPlacement] = useState<string>(menu?.placement ?? 'custom');
  const [maxDepth, setMaxDepth] = useState(String(menu?.max_depth ?? 3));
  const [hideUnavailable, setHideUnavailable] = useState(menu?.hide_unavailable_targets ?? true);
  const [rows, setRows] = useState<MenuRow[]>(() => rowsFromTree(menu?.items ?? []));
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const depthLimit = Number(maxDepth);

  const patchRow = (index: number, patch: Partial<MenuRow>) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };
  const addRow = () => {
    setRows((current) => [
      ...current,
      {
        key: newKey(),
        id: undefined,
        depth: 0,
        name: '',
        link_type: 'url',
        target_id: null,
        target_label: null,
        url: '/',
        open_in_new_tab: false,
        is_visible: true,
        use_target_name: false,
      },
    ]);
  };

  const failure = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.menus.form.failed));
  };

  const save = async () => {
    setProblem(null);
    setSaving(true);
    const fields = {
      name: name.trim(),
      placement: placement as Menu['placement'],
      max_depth: depthLimit,
      hide_unavailable_targets: hideUnavailable,
    };
    try {
      if (menu === null) {
        const created = await callOperation(client, menuCreate, {
          ...fields,
          ...(slug.trim() === '' ? {} : { slug: slug.trim() }),
          items: treeFromRows(rows),
        });
        await queryClient.invalidateQueries();
        void router.navigate({
          to: '/$orgSlug/$storeSlug/$envSlug/menus/$menuId',
          params: { ...params, menuId: created.id },
        });
      } else {
        const updated = await callOperation(client, menuUpdate, {
          id: menu.id,
          expected_version: menu.version,
          ...fields,
          slug: slug.trim(),
        });
        await callOperation(client, menuReplaceTree, {
          id: menu.id,
          expected_version: updated.version,
          items: treeFromRows(rows),
        });
        await queryClient.invalidateQueries();
      }
      toast.show({ message: t(m.menus.form.saved) });
    } catch (error) {
      failure(error);
    } finally {
      setSaving(false);
    }
  };

  const linkOptions = MENU_LINK_TYPE_VALUES.map((value) => ({
    value,
    label: t(m.menus.linkTypes[value]),
  }));

  return (
    <>
      <PageHeader
        title={menu?.name ?? t(m.menus.newTitle)}
        actions={
          <>
            {menu && canDelete ? (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setConfirming(true);
                }}
              >
                {t(m.menus.form.delete)}
              </Button>
            ) : null}
            {canWrite ? (
              <Button
                variant="primary"
                disabled={saving}
                onClick={() => {
                  void save();
                }}
              >
                {t(menu === null ? m.menus.form.create : m.menus.form.save)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="flex max-w-5xl flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-4">
          <Field id="menu-name" label={t(m.menus.form.name)}>
            <Input
              id="menu-name"
              value={name}
              disabled={!canWrite}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <Field id="menu-slug" label={t(m.menus.form.slug)}>
            <Input
              id="menu-slug"
              className="num"
              value={slug}
              disabled={!canWrite}
              onChange={(event) => {
                setSlug(event.target.value);
              }}
            />
          </Field>
          <Field id="menu-placement" label={t(m.menus.form.placement)}>
            <Select
              id="menu-placement"
              value={placement}
              disabled={!canWrite}
              onValueChange={setPlacement}
              options={MENU_PLACEMENT_VALUES.map((value) => ({
                value,
                label: t(m.menus.placements[value]),
              }))}
            />
          </Field>
          <Field id="menu-depth" label={t(m.menus.form.maxDepth)}>
            <Select
              id="menu-depth"
              value={maxDepth}
              disabled={!canWrite}
              onValueChange={setMaxDepth}
              options={['1', '2', '3', '4', '5'].map((value) => ({ value, label: value }))}
            />
          </Field>
        </div>
        <div className="flex items-center gap-2 text-sm">
          <Checkbox
            id="menu-hide"
            checked={hideUnavailable}
            disabled={!canWrite}
            onCheckedChange={(checked) => {
              setHideUnavailable(checked);
            }}
          />
          <label htmlFor="menu-hide">{t(m.menus.form.hideUnavailable)}</label>
        </div>
        <h2 className="text-sm font-semibold">{t(m.menus.form.items)}</h2>
        {rows.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.menus.form.noItems)}</p>
        ) : null}
        <ul className="flex flex-col gap-2" aria-label={t(m.menus.form.items)}>
          {rows.map((row, index) => (
            <li
              key={row.key}
              className="border-border flex flex-wrap items-center gap-2 rounded-md border p-2"
              style={{ marginLeft: `${String(row.depth * 24)}px` }}
            >
              <Input
                aria-label={t(m.menus.form.itemName)}
                className="w-44"
                value={row.name}
                disabled={!canWrite}
                onChange={(event) => {
                  patchRow(index, { name: event.target.value });
                }}
              />
              <Select
                aria-label={t(m.menus.form.linkType)}
                className="w-40"
                value={row.link_type}
                disabled={!canWrite}
                onValueChange={(next) => {
                  patchRow(index, {
                    link_type: next as MenuLinkType,
                    target_id: null,
                    target_label: null,
                  });
                }}
                options={linkOptions}
              />
              {row.link_type === 'url' ? (
                <Input
                  aria-label={t(m.menus.form.url)}
                  className="num w-56"
                  value={row.url}
                  disabled={!canWrite}
                  onChange={(event) => {
                    patchRow(index, { url: event.target.value });
                  }}
                />
              ) : row.link_type === 'none' ? null : (
                <div className="w-56">
                  <EntityPicker
                    label={t(m.menus.form.target)}
                    disabled={!canWrite}
                    queryKey={['menu-target', row.link_type]}
                    search={targetSearch(client, row.link_type)}
                    value={
                      row.target_id === null
                        ? []
                        : [{ id: row.target_id, label: row.target_label ?? row.target_id }]
                    }
                    onChange={(picked) => {
                      const first = picked[0];
                      patchRow(index, {
                        target_id: first?.id ?? null,
                        target_label: first?.label ?? null,
                        ...(row.name.trim() === '' && first ? { name: first.label } : {}),
                      });
                    }}
                  />
                </div>
              )}
              <label className="flex items-center gap-1 text-xs">
                <Checkbox
                  checked={row.is_visible}
                  disabled={!canWrite}
                  onCheckedChange={(checked) => {
                    patchRow(index, { is_visible: checked });
                  }}
                />
                {t(m.menus.form.visible)}
              </label>
              <label className="flex items-center gap-1 text-xs">
                <Checkbox
                  checked={row.open_in_new_tab}
                  disabled={!canWrite}
                  onCheckedChange={(checked) => {
                    patchRow(index, { open_in_new_tab: checked });
                  }}
                />
                {t(m.menus.form.newTab)}
              </label>
              {canWrite ? (
                <div className="ml-auto flex gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.menus.form.moveUp)}
                    onClick={() => {
                      setRows((current) => move(current, index, -1));
                    }}
                  >
                    <ChevronUp className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.menus.form.moveDown)}
                    onClick={() => {
                      setRows((current) => move(current, index, 1));
                    }}
                  >
                    <ChevronDown className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.menus.form.outdent)}
                    onClick={() => {
                      setRows((current) => outdent(current, index));
                    }}
                  >
                    <IndentDecrease className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.menus.form.indent)}
                    onClick={() => {
                      setRows((current) => indent(current, index, depthLimit));
                    }}
                  >
                    <IndentIncrease className="size-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={t(m.menus.form.remove)}
                    onClick={() => {
                      setRows((current) => remove(current, index));
                    }}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {canWrite ? (
          <div>
            <Button onClick={addRow}>{t(m.menus.form.addItem)}</Button>
          </div>
        ) : null}
      </div>
      {menu ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t(m.menus.form.deleteTitle)}
          body={t(m.menus.form.deleteBody)}
          confirmLabel={t(m.menus.form.delete)}
          destructive
          onConfirm={() => {
            void (async () => {
              try {
                await callOperation(client, menuDelete, { id: menu.id });
                setConfirming(false);
                await queryClient.invalidateQueries();
                void router.navigate({ to: '/$orgSlug/$storeSlug/$envSlug/menus', params });
              } catch (error) {
                setConfirming(false);
                failure(error);
              }
            })();
          }}
        />
      ) : null}
    </>
  );
}
