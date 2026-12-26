import { callOperation } from '@commerce/api-client';
import { taxExemptionReject, taxExemptionRevoke, type TaxExemption } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Textarea } from '../../../shared/ui';
import type { Client } from '../api/queries';
import { problemText } from '../lib/errors';
import { exemptionMessages as m } from '../lib/exemption-messages';
import { taxMessages } from '../lib/messages';

/** Rejecting needs a reason: the customer reads it (BR-F12-32). */
export function RejectDialog({
  client,
  exemption,
  onClose,
}: {
  client: Client;
  exemption: TaxExemption;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const reject = async () => {
    setBusy(true);
    try {
      await callOperation(client, taxExemptionReject, { id: exemption.id, reason: reason.trim() });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemText(error, t(taxMessages.failed)));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.rejectTitle)}
      description={t(m.rejectBody)}
      footer={
        <Button
          variant="primary"
          disabled={busy || reason.trim() === ''}
          onClick={() => void reject()}
        >
          {t(m.reject)}
        </Button>
      }
    >
      <div className="flex flex-col gap-1 text-sm">
        <label htmlFor={id}>{t(m.rejectReason)}</label>
        <Textarea
          id={id}
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
          }}
        />
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** Asks before revoking: a revoked exemption cannot come back. */
export function RevokeDialog({
  count,
  onClose,
  onConfirm,
}: {
  count: number;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.revokeTitle, { count })}
      body={t(m.revokeBody)}
      confirmLabel={t(m.revoke)}
      destructive
      onConfirm={onConfirm}
    />
  );
}

export const revokeExemption = (client: Client, id: string) =>
  callOperation(client, taxExemptionRevoke, { id });
