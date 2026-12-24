import type { ApiClientOptions } from '@commerce/api-client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Select } from '../../../shared/ui';
import { verifyAuditMonth } from '../api/queries';
import { auditMessages } from '../messages';

/** The log is kept for years; two of them cover what is checked in practice. */
const MONTHS = 24;

/** This month and the ones before it, newest first, as `YYYY-MM` (UTC, like the log's months). */
function recentMonths(): string[] {
  const now = new Date();
  return Array.from({ length: MONTHS }, (_, back) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7),
  );
}

type VerifyDialogProps = {
  api: ApiClientOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** "Verify integrity" of F02 12.16: pick a month, see whether its hash chain is intact (BR-F02-92). */
export function VerifyDialog({ api, open, onOpenChange }: VerifyDialogProps) {
  const t = useT();
  const messages = auditMessages.verify;
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const mutation = useMutation({ mutationFn: () => verifyAuditMonth(api, month) });
  const result = mutation.data;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(messages.title)}
      footer={
        <Button
          variant="primary"
          disabled={mutation.isPending}
          onClick={() => {
            mutation.mutate();
          }}
        >
          {t(messages.run)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex flex-col gap-1">
          <label htmlFor="audit-verify-month">{t(messages.month)}</label>
          <Select
            id="audit-verify-month"
            aria-label={t(messages.month)}
            value={month}
            onValueChange={setMonth}
            options={recentMonths().map((value) => ({ value, label: value }))}
          />
        </div>
        {result ? (
          <p role="status" className={result.ok ? undefined : 'text-bad-fg'}>
            {result.ok
              ? t(messages.ok, { month: result.month, chains: result.chains })
              : t(messages.broken, { month: result.month, id: result.first_bad_id ?? '' })}
          </p>
        ) : null}
        {mutation.isError ? (
          <p role="alert" className="text-bad-fg">
            {t(messages.failed)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
