import type { MediaSettings } from '@commerce/contracts';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import {
  precheckFile,
  uploadMessages,
  useUploadQueue,
  type PrecheckProblem,
} from '../../../shared/uploads';
import type { FolderNode } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';
import { folderFromOption, folderOptions, parseTags } from './bulk-dialogs';

type UploadDialogProps = {
  tree: { user: FolderNode[]; system: FolderNode[] };
  /** The folder the library shows; uploads land there by default (§12.1). */
  folderId: string | null;
  settings: MediaSettings | undefined;
  initialFiles?: readonly File[];
  onClose: () => void;
};

export function useProblemText() {
  const t = useT();
  const format = useFormat();
  return (problem: PrecheckProblem, file: File): string => {
    switch (problem.code) {
      case 'EMPTY':
        return t(uploadMessages.errors.EMPTY);
      case 'TYPE':
        return t(uploadMessages.errors.TYPE);
      case 'TOO_LARGE':
        return t(uploadMessages.errors.TOO_LARGE, {
          size: format.bytes(file.size),
          kind: t(uploadMessages.kinds[problem.kind]),
          max: format.bytes(problem.max),
        });
    }
  };
}

/** The upload modal (F09 §12.3): files, pre-check, destination, visibility and tags. */
export function UploadDialog({
  tree,
  folderId,
  settings,
  initialFiles = [],
  onClose,
}: UploadDialogProps) {
  const t = useT();
  const format = useFormat();
  const queue = useUploadQueue();
  const problemText = useProblemText();
  const [files, setFiles] = useState<readonly File[]>(initialFiles);
  const [folder, setFolder] = useState(folderId ?? '__root__');
  const [visibility, setVisibility] = useState<'public' | 'private'>(
    settings?.default_visibility ?? 'public',
  );
  const [tags, setTags] = useState('');
  const checked = files.map((file) => ({ file, problem: precheckFile(file, settings) }));
  const valid = checked.filter((entry) => entry.problem === null).map((entry) => entry.file);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.uploadTitle)}
      variant="large"
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={valid.length === 0 || !queue}
            onClick={() => {
              const target = folderFromOption(folder);
              queue?.add(valid, {
                ...(target === null ? {} : { folderId: target }),
                visibility,
                tags: parseTags(tags),
                dedupe: settings?.dedupe_mode ?? 'off',
              });
              onClose();
            }}
          >
            {t(m.uploadStart, { count: valid.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.uploadPick)}</span>
          <Input
            type="file"
            multiple
            onChange={(event) => {
              const picked = [...(event.target.files ?? [])];
              setFiles([...files, ...picked]);
              event.target.value = '';
            }}
          />
          <span className="text-muted-fg text-xs">{t(m.uploadDrop)}</span>
        </label>
        {checked.length > 0 ? (
          <ul className="border-border max-h-56 overflow-auto rounded border">
            {checked.map(({ file, problem }, index) => (
              <li
                key={`${file.name}:${String(file.size)}:${String(file.lastModified)}`}
                className="border-border flex items-center gap-2 border-b px-2 py-1 last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate">{file.name}</span>
                <span className="text-muted-fg num text-xs">{format.bytes(file.size)}</span>
                {problem === null ? null : (
                  <span role="alert" className="text-bad-fg text-xs">
                    {problemText(problem, file)}
                  </span>
                )}
                <Button
                  size="icon"
                  variant="ghost"
                  className="size-6"
                  aria-label={t(m.uploadRemove, { name: file.name })}
                  onClick={() => {
                    setFiles(files.filter((_, at) => at !== index));
                  }}
                >
                  <X className="size-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.uploadFolder)}</span>
            <Select
              aria-label={t(m.uploadFolder)}
              value={folder}
              onValueChange={setFolder}
              options={folderOptions(tree, t(m.root))}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.uploadVisibility)}</span>
            <Select
              aria-label={t(m.uploadVisibility)}
              value={visibility}
              onValueChange={(value) => {
                setVisibility(value as 'public' | 'private');
              }}
              options={[
                { value: 'public', label: t(m.visibility.public) },
                { value: 'private', label: t(m.visibility.private) },
              ]}
            />
          </label>
        </div>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.uploadTags)}</span>
          <Input
            value={tags}
            onChange={(event) => {
              setTags(event.target.value);
            }}
          />
        </label>
        <p className="text-muted-fg text-xs">{t(m.uploadAltLater)}</p>
      </div>
    </Dialog>
  );
}
