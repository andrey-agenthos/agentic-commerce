import { ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import type { AuditFilter } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, RadioGroup, RadioGroupItem } from '../../../shared/ui';
import { startAuditExport } from '../api/queries';
import { auditMessages } from '../messages';

type ExportDialogProps = {
  api: ApiClientOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filter: AuditFilter;
};

/** The export modal of F02 12.16: format, changes toggle, the filters in force; the file arrives by email. */
export function ExportDialog({ api, open, onOpenChange, filter }: ExportDialogProps) {
  const t = useT();
  const messages = auditMessages.export;
  const [format, setFormat] = useState<'csv' | 'jsonl'>('csv');
  const [includeChanges, setIncludeChanges] = useState(true);
  const mutation = useMutation({
    mutationFn: () => startAuditExport(api, { filter, format, includeChanges }),
  });
  const code = mutation.error instanceof ApiRequestError ? mutation.error.code : null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(messages.title)}
      description={t(messages.filters)}
      footer={
        <Button
          variant="primary"
          disabled={mutation.isPending || mutation.isSuccess}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(messages.start)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <fieldset>
          <legend className="mb-1 font-medium">{t(messages.format)}</legend>
          <RadioGroup
            className="flex-row gap-4"
            value={format}
            onValueChange={(value) => {
              setFormat(value as 'csv' | 'jsonl');
            }}
          >
            {(['csv', 'jsonl'] as const).map((value) => (
              <label key={value} className="flex items-center gap-1.5">
                <RadioGroupItem value={value} />
                {t(messages[value])}
              </label>
            ))}
          </RadioGroup>
        </fieldset>
        <label className="flex items-center gap-2">
          <Checkbox
            checked={includeChanges}
            onCheckedChange={(checked) => {
              setIncludeChanges(checked);
            }}
          />
          {t(messages.includeChanges)}
        </label>
        {mutation.isSuccess ? <p role="status">{t(messages.queued)}</p> : null}
        {mutation.isError ? (
          <p role="alert" className="text-bad-fg">
            {t(
              code === 'FEATURE_NOT_IN_PLAN'
                ? messages.planGate
                : code === 'TOO_MANY_ROWS'
                  ? messages.tooMany
                  : messages.failed,
            )}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
