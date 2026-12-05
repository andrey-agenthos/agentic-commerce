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
import { useState } from 'react';
import { useAccess } from '../access';
import { useT } from '../i18n';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Dialog } from '../ui/dialog';
import { Input } from '../ui/input';
import { Tabs, TabsList, TabsTrigger } from '../ui/tabs';
import { viewMessages } from './messages';
import { savedViewsQuery } from './queries';
import type { ListState } from '../list/list-state';
import { isDirty, stateToDefinition } from './view-state';

type ViewTabsProps = {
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

/** The view tabs of a list (F25 12.5): all, the system, shared and own views, and what to do with them. */
export function ViewTabs({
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
}: ViewTabsProps) {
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

  const update = useMutation({
    mutationFn: (view: SavedView) =>
      callOperation(client, savedViewUpdate, {
        id: view.id,
        expected_version: view.version,
        definition: stateToDefinition(state, { columns, density }),
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (view: SavedView) => callOperation(client, savedViewDelete, { id: view.id }),
    onSuccess: async () => {
      onSelect(null);
      await refresh();
    },
  });
  const makeDefault = useMutation({
    mutationFn: (id: string | null) =>
      callOperation(client, savedViewSetDefault, { resource_key: resourceKey, id }),
    onSuccess: refresh,
  });

  const dirty = active ? isDirty(active, state) : false;
  const isDefault = active !== undefined && active.id === defaultViewId;
  const pinned = active !== undefined && pinnedIds.includes(active.id);

  return (
    <div className="border-border flex flex-wrap items-center gap-2 border-b px-4 py-1.5">
      <Tabs
        value={activeId}
        onValueChange={(value) => {
          onSelect(views.find((view) => view.id === value) ?? null);
        }}
      >
        <TabsList aria-label={t(viewMessages.tabs)}>
          <TabsTrigger value="all">{t(viewMessages.all)}</TabsTrigger>
          {views.map((view) => (
            <TabsTrigger key={view.id} value={view.id}>
              {view.name}
              {view.id === defaultViewId ? (
                <span className="sr-only">{t(viewMessages.defaultMark)}</span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {dirty ? <span className="text-muted-fg text-xs">{t(viewMessages.modified)}</span> : null}
      {active?.can_edit && dirty ? (
        <Button
          size="sm"
          disabled={update.isPending}
          onClick={() => {
            update.mutate(active);
          }}
        >
          {t(viewMessages.update)}
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          setSaving(true);
        }}
      >
        {t(viewMessages.save)}
      </Button>
      {active ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            disabled={makeDefault.isPending}
            onClick={() => {
              makeDefault.mutate(isDefault ? null : active.id);
            }}
          >
            {t(isDefault ? viewMessages.clearDefault : viewMessages.makeDefault)}
          </Button>
          {onTogglePin ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                onTogglePin(active);
              }}
            >
              {t(pinned ? viewMessages.unpin : viewMessages.pin)}
            </Button>
          ) : null}
          {active.can_edit ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDeleting(true);
              }}
            >
              {t(viewMessages.delete)}
            </Button>
          ) : null}
        </>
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
    </div>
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
            <input
              type="checkbox"
              checked={shared}
              onChange={(event) => {
                setShared(event.target.checked);
              }}
            />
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
