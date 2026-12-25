import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { urlRedirectPurgeUnused } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Select, useToast } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.redirects.cleanUp;
const DAYS = ['90', '180', '365'] as const;

/** Deletes the redirects nobody used for a while, after showing how many (F21 §12.7). */
export function RedirectCleanUpDialog({
  client,
  onDone,
  onClose,
}: {
  client: ApiClientOptions & { environmentId: string };
  onDone: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [days, setDays] = useState<string>('180');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = { no_hits_days: Number(days) };
  const preview = useQuery(
    operationQueryOptions(client, urlRedirectPurgeUnused, { ...input, dry_run: true }),
  );
  const count = preview.data?.count ?? 0;

  const run = async () => {
    setBusy(true);
    setFailed(false);
    let deleted = 0;
    try {
      for (;;) {
        const part = await callOperation(client, urlRedirectPurgeUnused, input);
        deleted += part.deleted;
        if (part.deleted === 0 || part.count <= part.deleted) break;
      }
      toast.show({ message: t(m.done, { count: deleted }) });
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
      await onDone();
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title)}
    >
      <div className="flex flex-col gap-4">
        <Field id="redirect-clean-up-days" label={t(m.days)} hint={t(m.hint)}>
          <Select
            id="redirect-clean-up-days"
            value={days}
            onValueChange={setDays}
            options={DAYS.map((value) => ({
              value,
              label: t(m.dayCount, { count: Number(value) }),
            }))}
          />
        </Field>
        {preview.data ? (
          <div role="status" className="flex flex-col gap-2 text-sm">
            <p>{t(m.found, { count })}</p>
            {preview.data.sample.length > 0 ? (
              <ul className="num max-h-40 overflow-y-auto">
                {preview.data.sample.map((row) => (
                  <li key={row.id}>{row.source_path}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {failed || preview.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.failed)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t(m.cancel)}
          </Button>
          <Button
            type="button"
            variant="danger"
            disabled={busy || count === 0}
            onClick={() => void run()}
          >
            {t(m.run, { count })}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
