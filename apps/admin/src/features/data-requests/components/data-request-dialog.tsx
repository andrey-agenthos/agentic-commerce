import { ApiRequestError, callOperation } from '@commerce/api-client';
import { gdprRequestCreate, type GdprRequest } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Textarea,
} from '../../../shared/ui';
import type { Client } from '../api/queries';
import { dataRequestMessages as m } from '../lib/messages';

type RequestType = GdprRequest['type'];
/** Typed to confirm, the same in every language (§12.3). */
const CONFIRMATION = 'ERASE';

function Choice({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      {children}
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

/** §12.3, §12.5 asks for an export or an erasure: of a customer, or of whoever has an email. */
export function DataRequestDialog({
  client,
  types,
  customerId,
  onClose,
  onCreated,
}: {
  client: Client;
  /** What the user may ask for; with two, the dialog asks which. */
  types: readonly RequestType[];
  customerId?: string;
  onClose: () => void;
  onCreated: (request: GdprRequest) => void;
}) {
  const t = useT();
  const id = useId();
  const queryClient = useQueryClient();
  const [type, setType] = useState<RequestType>(types[0] ?? 'export');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [immediate, setImmediate] = useState(false);
  const [reviews, setReviews] = useState(false);
  const [openOrders, setOpenOrders] = useState(0);
  const [force, setForce] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const erasure = type === 'erasure';
  const ready =
    note.trim() !== '' &&
    (customerId !== undefined || email.trim() !== '') &&
    (!erasure || typed === CONFIRMATION);

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const request = await callOperation(client, gdprRequestCreate, {
        type,
        ...(customerId === undefined
          ? { subject_email: email.trim() }
          : { customer_id: customerId }),
        legal_basis_note: note.trim(),
        ...(erasure && immediate ? { immediate: true } : {}),
        ...(erasure && reviews ? { erase_review_content: true } : {}),
        ...(erasure && force ? { force: true } : {}),
      });
      await queryClient.invalidateQueries();
      onCreated(request);
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const orders = first?.code === 'ACTIVE_ORDERS' ? first.details?.['orders_count'] : undefined;
      if (typeof orders === 'number') setOpenOrders(orders);
      setProblem(first?.message ?? t(m.form.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(types.length > 1 ? m.form.title : erasure ? m.form.eraseTitle : m.form.exportTitle)}
      description={t(erasure ? m.form.eraseBody : m.form.exportBody)}
      footer={
        <Button variant="primary" disabled={busy || !ready} onClick={() => void submit()}>
          {t(erasure ? m.form.submitErase : m.form.submitExport)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {types.length > 1 ? (
          <div className="flex flex-col gap-2">
            <span id={`${id}-type`}>{t(m.form.type)}</span>
            <RadioGroup
              aria-labelledby={`${id}-type`}
              value={type}
              onValueChange={(value) => {
                setType(value as RequestType);
              }}
            >
              {types.map((value) => (
                <Choice key={value} id={`${id}-${value}`} label={t(m.types[value])}>
                  <RadioGroupItem id={`${id}-${value}`} value={value} />
                </Choice>
              ))}
            </RadioGroup>
          </div>
        ) : null}
        {customerId === undefined ? (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-email`}>{t(m.form.email)}</label>
            <Input
              id={`${id}-email`}
              type="email"
              autoComplete="off"
              maxLength={254}
              aria-describedby={`${id}-email-hint`}
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
              }}
            />
            <p id={`${id}-email-hint`} className="text-muted-fg text-xs">
              {t(m.form.emailHint)}
            </p>
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`}>{t(m.form.note)}</label>
          <Textarea
            id={`${id}-note`}
            rows={2}
            maxLength={2000}
            aria-describedby={`${id}-note-hint`}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
          <p id={`${id}-note-hint`} className="text-muted-fg text-xs">
            {t(m.form.noteHint)}
          </p>
        </div>
        {erasure ? (
          <div className="flex flex-col gap-2">
            <Choice id={`${id}-immediate`} label={t(m.form.immediate)}>
              <Checkbox id={`${id}-immediate`} checked={immediate} onCheckedChange={setImmediate} />
            </Choice>
            <Choice id={`${id}-reviews`} label={t(m.form.reviews)}>
              <Checkbox id={`${id}-reviews`} checked={reviews} onCheckedChange={setReviews} />
            </Choice>
            {openOrders > 0 ? (
              <>
                <Choice id={`${id}-force`} label={t(m.form.force)}>
                  <Checkbox id={`${id}-force`} checked={force} onCheckedChange={setForce} />
                </Choice>
                <p className="text-warn-fg text-xs">{t(m.form.forceHint, { count: openOrders })}</p>
              </>
            ) : null}
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-typed`}>{t(m.form.confirm, { word: CONFIRMATION })}</label>
              <Input
                id={`${id}-typed`}
                autoComplete="off"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
              />
            </div>
          </div>
        ) : null}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
