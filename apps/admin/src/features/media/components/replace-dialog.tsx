import type { Asset } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input } from '../../../shared/ui';
import { kindOfFile, useUploadQueue } from '../../../shared/uploads';
import { mediaMessages as m } from '../lib/messages';

type ReplaceDialogProps = { asset: Asset; versionDays: number; onClose: () => void };

/** §12.3 Replace file: same kind only, an optional change note, sent through the upload queue. */
export function ReplaceDialog({ asset, versionDays, onClose }: ReplaceDialogProps) {
  const t = useT();
  const queue = useUploadQueue();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const wrongKind = file !== null && asset.kind !== 'other' && kindOfFile(file) !== asset.kind;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.replaceTitle, { name: asset.name })}
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={file === null || wrongKind || !queue}
            onClick={() => {
              if (file === null) return;
              queue?.add([file], { replaceAssetId: asset.id, changeNote: note.trim() });
              onClose();
            }}
          >
            {t(m.replaceStart)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.uploadPick)}</span>
          <Input
            type="file"
            onChange={(event) => {
              setFile(event.target.files?.[0] ?? null);
            }}
          />
        </label>
        {wrongKind ? (
          <p role="alert" className="text-bad-fg">
            {t(m.replaceKindWarning)}
          </p>
        ) : null}
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.replaceNote)}</span>
          <Input
            value={note}
            maxLength={500}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        <p className="text-muted-fg text-xs">{t(m.replaceKept, { days: versionDays })}</p>
      </div>
    </Dialog>
  );
}
