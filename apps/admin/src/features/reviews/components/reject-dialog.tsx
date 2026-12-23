import type { REVIEW_MODERATION_REASON_VALUES } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Select, Textarea } from '../../../shared/ui';
import { reviewsMessages as m } from '../lib/messages';

export type ModerationReason = (typeof REVIEW_MODERATION_REASON_VALUES)[number];
export type Rejection = { reason: ModerationReason; note: string | null; notify: boolean };

/** The reasons staff pick when rejecting (§12.6); the others are set by the pipeline. */
const REJECT_REASONS = [
  'profanity',
  'spam',
  'off_topic',
  'personal_info',
  'duplicate',
  'fake',
  'other',
] as const satisfies readonly ModerationReason[];

/**
 * Reject with a reason (§12.6 `R`): one review takes a note and "Notify author"; a bulk rejection
 * (`review.bulk_moderate`) only takes the reason.
 */
export function RejectDialog({
  count,
  onClose,
  onSubmit,
}: {
  /** Set for a bulk rejection. */
  count?: number;
  onClose: () => void;
  onSubmit: (rejection: Rejection) => void;
}) {
  const t = useT();
  const [reason, setReason] = useState<ModerationReason>('spam');
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(false);
  const bulk = count !== undefined;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={bulk ? t(m.reject.titleBulk, { count }) : t(m.reject.title)}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onSubmit({ reason, note: note.trim() === '' ? null : note.trim(), notify });
          }}
        >
          {t(m.action.reject)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.reject.reason)}
          <Select
            aria-label={t(m.reject.reason)}
            value={reason}
            onValueChange={(value) => {
              setReason(value as ModerationReason);
            }}
            options={REJECT_REASONS.map((value) => ({ value, label: t(m.reason[value]) }))}
          />
        </label>
        {bulk ? null : (
          <>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.reject.note)}
              <Textarea
                rows={3}
                maxLength={1000}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={notify} onCheckedChange={setNotify} />
              {t(m.reject.notify)}
            </label>
          </>
        )}
      </div>
    </Dialog>
  );
}
