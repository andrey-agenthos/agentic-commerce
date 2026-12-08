import { assetImportFromUrl } from '@commerce/contracts';
import { callOperation } from '@commerce/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, RadioGroup, RadioGroupItem, Select, Textarea } from '../../../shared/ui';
import { useMediaApi } from '../hooks/use-media-api';
import type { FolderNode } from '../lib/library';
import { mediaMessages as m } from '../lib/messages';
import { folderFromOption, folderOptions } from './bulk-dialogs';
import { refreshAssets } from './delete-dialog';

type UrlImportDialogProps = {
  tree: { user: FolderNode[]; system: FolderNode[] };
  folderId: string | null;
  onClose: () => void;
};

const MAX_URLS = 100;

type ErrorKey = keyof typeof m.importErrors;

/** §12.3 "Import from URLs": one URL per line into `asset.import_from_url` (F09.8). */
export function UrlImportDialog({ tree, folderId, onClose }: UrlImportDialogProps) {
  const t = useT();
  const api = useMediaApi();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [folder, setFolder] = useState(folderId ?? '__root__');
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [duplicate, setDuplicate] = useState<'reuse' | 'create'>('reuse');
  const urls = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const run = useMutation({
    mutationFn: () => {
      const target = folderFromOption(folder);
      return callOperation(api, assetImportFromUrl, {
        items: urls.map((url) => ({
          url,
          visibility,
          ...(target === null ? {} : { folder_id: target }),
        })),
        on_duplicate: duplicate,
      });
    },
    onSuccess: async () => {
      await refreshAssets(queryClient);
    },
  });
  const results = run.data?.items;
  const errorText = (code: string) =>
    t(m.importErrors[(code in m.importErrors ? code : 'other') as ErrorKey]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.importTitle)}
      variant="large"
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          {results ? null : (
            <Button
              variant="primary"
              disabled={urls.length === 0 || urls.length > MAX_URLS || run.isPending}
              onClick={() => {
                run.mutate();
              }}
            >
              {t(m.importStart, { count: urls.length })}
            </Button>
          )}
        </>
      }
    >
      {results ? (
        <section aria-label={t(m.importResults)} className="flex flex-col gap-1 text-sm">
          <ul className="flex flex-col gap-1">
            {results.map((item, index) => (
              <li
                key={`${item.url}-${String(index)}`}
                className="border-border flex items-center gap-3 border-b py-1"
              >
                <span className="min-w-0 flex-1 truncate">{item.url}</span>
                <span className={item.error ? 'text-bad-fg text-xs' : 'text-muted-fg text-xs'}>
                  {item.error
                    ? errorText(item.error.code)
                    : item.session_id === null
                      ? t(m.importExternal)
                      : t(m.importStarted)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.importUrlsLabel)}</span>
            <Textarea
              rows={8}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
            <span className="text-muted-fg text-xs">{t(m.importUrlsHint)}</span>
          </label>
          {run.isError ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(m.importErrors.other)}
            </p>
          ) : null}
          {urls.length > MAX_URLS ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(m.importTooMany)}
            </p>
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
          <fieldset className="flex flex-col gap-1">
            <legend className="font-medium">{t(m.importDuplicate)}</legend>
            <RadioGroup
              aria-label={t(m.importDuplicate)}
              value={duplicate}
              onValueChange={(value) => {
                setDuplicate(value as 'reuse' | 'create');
              }}
            >
              {(['reuse', 'create'] as const).map((value) => (
                <label key={value} className="flex items-center gap-2">
                  <RadioGroupItem value={value} />
                  <span>{t(value === 'reuse' ? m.importReuse : m.importCreate)}</span>
                </label>
              ))}
            </RadioGroup>
          </fieldset>
        </div>
      )}
    </Dialog>
  );
}
