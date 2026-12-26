import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import {
  savedViewCreate,
  savedViewDelete,
  savedViewSetDefault,
  savedViewUpdate,
  type SavedView,
  type SavedViewResource,
} from '@commerce/contracts';
import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bookmark, Check, ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { useFailureToast } from '../ui/use-failure-toast';
import { viewMessages } from './messages';
import { savedViewsQuery } from './queries';
import type { ListState } from '../list/list-state';
import { isDirty, stateToDefinition } from './view-state';

type ViewMenuProps = {
  api: ApiClientOptions;
  environmentId: string;
  resourceKey: SavedViewResource;
  views: readonly SavedView[];
  defaultViewId: string | null;
  /** The view the list is showing, or "all". */
  activeId: string;
  state: ListState;
  columns: readonly string[];
  density: 'comfortable' | 'compact';
  onSelect: (view: SavedView | null) => void;
  /** Pins a view to the navigation (F25.5 pinned items). */
  onTogglePin?: (view: SavedView) => void;
  pinnedIds?: readonly string[];
};

const itemClass =
  'data-[highlighted]:bg-subtle data-[disabled]:text-muted-fg flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-not-allowed';

function ViewItem({ value, children }: { value: string; children: ReactNode }) {
  return (
    <DropdownMenu.RadioItem value={value} className={`${itemClass} pl-7 relative`}>
      <DropdownMenu.ItemIndicator className="absolute left-2 inline-flex">
        <Check aria-hidden="true" className="size-3.5" />
      </DropdownMenu.ItemIndicator>
      {children}
    </DropdownMenu.RadioItem>
  );
}

function ViewGroupLabel({ children }: { children: ReactNode }) {
  return (
    <DropdownMenu.Label className="text-muted-fg px-2 pt-2 pb-1 text-xs font-medium">
      {children}
    </DropdownMenu.Label>
  );
}

/**
 * The saved views of a list in the filter bar (F25 12.7, design README §2 row 2): a "Views" menu to
 * pick a view and manage the active one, and "Save view" / "Update view" when there is something to save.
 */
export function ViewMenu({
  api,
  environmentId,
  resourceKey,
  views,
  defaultViewId,
  activeId,
  state,
  columns,
  density,
  onSelect,
  onTogglePin,
  pinnedIds = [],
}: ViewMenuProps) {
  const t = useT();
  const { can } = useAccess();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const active = views.find((view) => view.id === activeId);
  const client = { ...api, environmentId };
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: savedViewsQuery(api, environmentId, resourceKey).queryKey,
    });

  const failed = useFailureToast();
  const update = useMutation({
    mutationFn: (view: SavedView) =>
      callOperation(client, savedViewUpdate, {
        id: view.id,
        expected_version: view.version,
        definition: stateToDefinition(state, { columns, density }),
      }),
    onSuccess: refresh,
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: (view: SavedView) => callOperation(client, savedViewDelete, { id: view.id }),
    onSuccess: async () => {
      onSelect(null);
      await refresh();
    },
    onError: failed,
  });
  const makeDefault = useMutation({
    mutationFn: (id: string | null) =>
      callOperation(client, savedViewSetDefault, { resource_key: resourceKey, id }),
    onSuccess: refresh,
    onError: failed,
  });

  const dirty = active ? isDirty(active, state) : false;
  const isDefault = active !== undefined && active.id === defaultViewId;
  const pinned = active !== undefined && pinnedIds.includes(active.id);
  // Without a view, there is something to save once the list differs from its plain state.
  const narrowed = state.chips.length > 0 || state.q !== '' || state.sort.length > 0;
  const showSave = active ? dirty : narrowed;
  const own = views.filter((view) => view.visibility === 'private');
  const shared = views.filter((view) => view.visibility !== 'private');
  const label = (view: SavedView) => (
    <>
      <span className="truncate">{view.name}</span>
      {view.id === defaultViewId ? (
        <span className="text-muted-fg ml-auto text-xs">{t(viewMessages.defaultMark)}</span>
      ) : null}
    </>
  );

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            size="sm"
            variant="secondary"
            className="max-w-56"
            aria-label={`${t(viewMessages.menu)}: ${active ? active.name : t(viewMessages.views)}${dirty ? ` (${t(viewMessages.modified)})` : ''}`}
          >
            <Bookmark aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{active ? active.name : t(viewMessages.views)}</span>
            {dirty ? (
              <span aria-hidden="true" className="bg-accent size-1.5 shrink-0 rounded-full" />
            ) : null}
            <ChevronDown aria-hidden="true" className="text-muted-fg size-3.5 shrink-0" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="bg-bg border-border z-50 max-h-[70vh] w-64 overflow-auto rounded-lg border p-1 shadow-lg"
          >
            <DropdownMenu.RadioGroup
              value={activeId}
              onValueChange={(value) => {
                onSelect(views.find((view) => view.id === value) ?? null);
              }}
            >
              <ViewItem value="all">{t(viewMessages.none)}</ViewItem>
              {own.length > 0 ? <ViewGroupLabel>{t(viewMessages.own)}</ViewGroupLabel> : null}
              {own.map((view) => (
                <ViewItem key={view.id} value={view.id}>
                  {label(view)}
                </ViewItem>
              ))}
              {shared.length > 0 ? (
                <ViewGroupLabel>{t(viewMessages.sharedGroup)}</ViewGroupLabel>
              ) : null}
              {shared.map((view) => (
                <ViewItem key={view.id} value={view.id}>
                  {label(view)}
                </ViewItem>
              ))}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator className="bg-border my-1 h-px" />
            {active ? (
              <>
                <DropdownMenu.Item
                  className={itemClass}
                  disabled={makeDefault.isPending}
                  onSelect={() => {
                    makeDefault.mutate(isDefault ? null : active.id);
                  }}
                >
                  {t(isDefault ? viewMessages.clearDefault : viewMessages.makeDefault)}
                </DropdownMenu.Item>
                {onTogglePin ? (
                  <DropdownMenu.Item
                    className={itemClass}
                    onSelect={() => {
                      onTogglePin(active);
                    }}
                  >
                    {t(pinned ? viewMessages.unpin : viewMessages.pin)}
                  </DropdownMenu.Item>
                ) : null}
                {active.can_edit ? (
                  <DropdownMenu.Item
                    className={`${itemClass} text-bad-fg`}
                    onSelect={() => {
                      setDeleting(true);
                    }}
                  >
                    {t(viewMessages.delete)}
                  </DropdownMenu.Item>
                ) : null}
                <DropdownMenu.Separator className="bg-border my-1 h-px" />
              </>
            ) : null}
            <DropdownMenu.Item
              className={itemClass}
              onSelect={() => {
                setSaving(true);
              }}
            >
              {t(viewMessages.saveAsNew)}
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {active?.can_edit && dirty ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={update.isPending}
          onClick={() => {
            update.mutate(active);
          }}
        >
          {t(viewMessages.update)}
        </Button>
      ) : showSave ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setSaving(true);
          }}
        >
          {t(viewMessages.save)}
        </Button>
      ) : null}
      {saving ? (
        <SaveViewDialog
          api={api}
          environmentId={environmentId}
          resourceKey={resourceKey}
          canShare={can('dashboard:manage_shared_views')}
          definition={stateToDefinition(state, { columns, density })}
          onClose={() => {
            setSaving(false);
          }}
          onSaved={(view) => {
            setSaving(false);
            void refresh();
            onSelect(view);
          }}
        />
      ) : null}
      {active ? (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title={t(viewMessages.deleteTitle, { name: active.name })}
          body={t(viewMessages.deleteBody)}
          confirmLabel={t(viewMessages.delete)}
          destructive
          onConfirm={() => {
            remove.mutate(active);
          }}
        />
      ) : null}
    </>
  );
}

type SaveViewDialogProps = {
  api: ApiClientOptions;
  environmentId: string;
  resourceKey: SavedViewResource;
  canShare: boolean;
  definition: SavedView['definition'];
  onClose: () => void;
  onSaved: (view: SavedView) => void;
};

function SaveViewDialog({
  api,
  environmentId,
  resourceKey,
  canShare,
  definition,
  onClose,
  onSaved,
}: SaveViewDialogProps) {
  const t = useT();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      callOperation({ ...api, environmentId }, savedViewCreate, {
        resource_key: resourceKey,
        name: name.trim(),
        visibility: shared ? 'shared' : 'private',
        definition,
      }),
    onSuccess: onSaved,
  });
  const code = create.error instanceof ApiRequestError ? create.error.code : null;
  const message =
    code === 'UNIQUE'
      ? viewMessages.nameTaken
      : code === 'PLAN_LIMIT_EXCEEDED'
        ? viewMessages.limit
        : viewMessages.failed;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(viewMessages.saveTitle)}
      footer={
        <Button
          variant="primary"
          disabled={name.trim() === '' || create.isPending}
          onClick={() => {
            create.mutate();
          }}
        >
          {t(viewMessages.save)}
        </Button>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (name.trim() !== '') create.mutate();
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(viewMessages.name)}
          <Input
            value={name}
            maxLength={80}
            // The dialog exists to name the view.
            // eslint-disable-next-line jsx-a11y/no-autofocus -- FE-48: focus starts on the only field
            autoFocus
            aria-invalid={create.isError ? true : undefined}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        {canShare ? (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={shared} onCheckedChange={setShared} />
            {t(viewMessages.shared)}
          </label>
        ) : null}
        {create.isError ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(message)}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
