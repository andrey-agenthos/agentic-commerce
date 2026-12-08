import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  assetFolderCreate,
  assetFolderDelete,
  assetFolderUpdate,
  type AssetFolder,
} from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Folder, FolderLock, Images, Inbox, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  RadioGroup,
  RadioGroupItem,
  cn,
} from '../../../shared/ui';
import type { FolderNode } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';

/** The drag payload of assets dragged onto a folder (§12.1 drag & drop = move). */
export const ASSET_DRAG_TYPE = 'application/x-commerce-assets';

type FolderTreeProps = {
  api: ApiClientOptions;
  tree: { user: FolderNode[]; system: FolderNode[] };
  current: string | undefined;
  onSelect: (folder: string | undefined) => void;
  canWrite: boolean;
  canDelete: boolean;
  /** Assets dropped on a folder (`null` = library root). */
  onDropAssets: (folderId: string | null, assetIds: string[]) => void;
};

type Editing =
  | { mode: 'create'; parent: AssetFolder | null }
  | { mode: 'rename'; folder: AssetFolder }
  | { mode: 'delete'; folder: AssetFolder }
  | null;

function dropProps(onDrop: (ids: string[]) => void) {
  return {
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      const raw = event.dataTransfer.getData(ASSET_DRAG_TYPE);
      if (raw === '') return;
      event.preventDefault();
      onDrop(raw.split(','));
    },
  };
}

function Entry({
  label,
  icon,
  active,
  depth = 0,
  count,
  onClick,
  actions,
  drop,
  children,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  depth?: number;
  count?: number | undefined;
  onClick: () => void;
  actions?: ReactNode;
  drop?: ReturnType<typeof dropProps> | undefined;
  children?: ReactNode;
}) {
  return (
    <li>
      <div className="group flex items-center" {...drop}>
        <Button
          variant="ghost"
          size="sm"
          aria-current={active ? 'page' : undefined}
          className={cn(
            'min-w-0 flex-1 justify-start font-normal',
            active && 'bg-subtle font-medium',
          )}
          style={{ paddingLeft: `${String(0.5 + depth * 0.75)}rem` }}
          onClick={onClick}
        >
          {icon}
          <span className="truncate">{label}</span>
          {count === undefined ? null : (
            <span className="text-muted-fg num ml-auto text-xs">{count}</span>
          )}
        </Button>
        {actions}
      </div>
      {children}
    </li>
  );
}

/** The folder tree of the library (F09 §12.1): All media, Unfiled, folders, System, Trash. */
export function FolderTree({
  api,
  tree,
  current,
  onSelect,
  canWrite,
  canDelete,
  onDropAssets,
}: FolderTreeProps) {
  const t = useT();
  const [editing, setEditing] = useState<Editing>(null);

  const renderNode = (node: FolderNode, depth: number): ReactNode => (
    <Entry
      key={node.id}
      label={node.name}
      icon={node.is_system ? <FolderLock className="size-4" /> : <Folder className="size-4" />}
      active={current === node.id}
      depth={depth}
      count={node.asset_count}
      onClick={() => {
        onSelect(node.id);
      }}
      drop={
        canWrite
          ? dropProps((ids) => {
              onDropAssets(node.id, ids);
            })
          : undefined
      }
      actions={
        !node.is_system && (canWrite || canDelete) ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t(m.folderActions, { name: node.name })}
                className="size-7 shrink-0"
              >
                <MoreHorizontal className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {canWrite ? (
                <>
                  <DropdownMenuItem
                    onSelect={() => {
                      setEditing({ mode: 'create', parent: node });
                    }}
                  >
                    {t(m.newSubfolder)}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setEditing({ mode: 'rename', folder: node });
                    }}
                  >
                    {t(m.rename)}
                  </DropdownMenuItem>
                </>
              ) : null}
              {canDelete ? (
                <DropdownMenuItem
                  destructive
                  onSelect={() => {
                    setEditing({ mode: 'delete', folder: node });
                  }}
                >
                  {t(m.deleteFolder)}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null
      }
    >
      {node.children.length > 0 ? (
        <ul>{node.children.map((child) => renderNode(child, depth + 1))}</ul>
      ) : null}
    </Entry>
  );

  return (
    <nav aria-label={t(m.folders)} className="flex flex-col gap-1 overflow-auto p-2 text-sm">
      <ul>
        <Entry
          label={t(m.allMedia)}
          icon={<Images className="size-4" />}
          active={current === undefined}
          onClick={() => {
            onSelect(undefined);
          }}
        />
        <Entry
          label={t(m.unfiled)}
          icon={<Inbox className="size-4" />}
          active={current === 'unfiled'}
          onClick={() => {
            onSelect('unfiled');
          }}
          drop={
            canWrite
              ? dropProps((ids) => {
                  onDropAssets(null, ids);
                })
              : undefined
          }
        />
      </ul>
      <div className="text-muted-fg mt-2 flex items-center justify-between px-2 text-xs">
        <span>{t(m.folders)}</span>
        {canWrite ? (
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label={t(m.newFolder)}
            onClick={() => {
              setEditing({ mode: 'create', parent: null });
            }}
          >
            <Plus className="size-3.5" />
          </Button>
        ) : null}
      </div>
      <ul>{tree.user.map((node) => renderNode(node, 0))}</ul>
      {tree.system.length > 0 ? (
        <>
          <div className="text-muted-fg mt-2 px-2 text-xs">{t(m.system)}</div>
          <ul>{tree.system.map((node) => renderNode(node, 0))}</ul>
        </>
      ) : null}
      <ul className="border-border mt-2 border-t pt-2">
        <Entry
          label={t(m.trash)}
          icon={<Trash2 className="size-4" />}
          active={current === 'trash'}
          onClick={() => {
            onSelect('trash');
          }}
        />
      </ul>
      {editing?.mode === 'create' || editing?.mode === 'rename' ? (
        <FolderNameDialog
          api={api}
          editing={editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      ) : null}
      {editing?.mode === 'delete' ? (
        <FolderDeleteDialog
          api={api}
          folder={editing.folder}
          onClose={(deleted) => {
            setEditing(null);
            if (deleted && current === editing.folder.id) onSelect(undefined);
          }}
        />
      ) : null}
    </nav>
  );
}

function folderError(t: ReturnType<typeof useT>, error: unknown): string {
  if (!(error instanceof ApiRequestError)) return t(m.folderErrors.generic);
  if (error.code === 'UNIQUE') return t(m.folderErrors.duplicate);
  if (error.code === 'FOLDER_DEPTH_EXCEEDED') {
    return t(m.folderErrors.depth);
  }
  return t(m.folderErrors.generic);
}

function FolderNameDialog({
  api,
  editing,
  onClose,
}: {
  api: ApiClientOptions;
  editing: { mode: 'create'; parent: AssetFolder | null } | { mode: 'rename'; folder: AssetFolder };
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState(editing.mode === 'rename' ? editing.folder.name : '');
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () =>
      editing.mode === 'create'
        ? callOperation(api, assetFolderCreate, {
            name: name.trim(),
            ...(editing.parent ? { parent_id: editing.parent.id } : {}),
          })
        : callOperation(api, assetFolderUpdate, { id: editing.folder.id, name: name.trim() }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => String(query.queryKey[0]).startsWith('asset_folder.'),
      });
      onClose();
    },
    onError: (error) => {
      setProblem(folderError(t, error));
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={editing.mode === 'create' ? t(m.newFolder) : t(m.rename)}
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              if (name.trim() === '') {
                setProblem(t(m.folderErrors.required));
                return;
              }
              save.mutate();
            }}
          >
            {editing.mode === 'create' ? t(m.create) : t(m.save)}
          </Button>
        </>
      }
    >
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t(m.folderName)}</span>
        <Input
          value={name}
          aria-invalid={problem !== null}
          onChange={(event) => {
            setName(event.target.value);
            setProblem(null);
          }}
        />
      </label>
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {problem}
        </p>
      )}
    </Dialog>
  );
}

function FolderDeleteDialog({
  api,
  folder,
  onClose,
}: {
  api: ApiClientOptions;
  folder: AssetFolder;
  onClose: (deleted: boolean) => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'move_contents_to_parent' | 'trash_contents'>(
    'move_contents_to_parent',
  );
  const remove = useMutation({
    mutationFn: () => callOperation(api, assetFolderDelete, { id: folder.id, mode }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        predicate: (query) => /^asset(_folder)?\./.test(String(query.queryKey[0])),
      });
      onClose(true);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.folderDeleteTitle, { name: folder.name })}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.cancel)}
          </Button>
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => {
              remove.mutate();
            }}
          >
            {t(m.folderDeleteConfirm)}
          </Button>
        </>
      }
    >
      <RadioGroup
        value={mode}
        onValueChange={(value) => {
          setMode(value as typeof mode);
        }}
        className="flex flex-col gap-2 text-sm"
      >
        <label className="flex items-center gap-2">
          <RadioGroupItem value="move_contents_to_parent" />
          {t(m.folderDeleteMove)}
        </label>
        <label className="flex items-center gap-2">
          <RadioGroupItem value="trash_contents" />
          {t(m.folderDeleteTrash)}
        </label>
      </RadioGroup>
      {remove.error instanceof ApiRequestError ? (
        <p role="alert" className="text-bad-fg mt-2 text-sm">
          {t(m.deleteFailed, { code: remove.error.code ?? '' })}
        </p>
      ) : null}
    </Dialog>
  );
}
