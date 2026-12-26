import { callOperation } from '@commerce/api-client';
import { vatOverride, vatValidate, type VatValidation } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { SettingsRow, SettingsSection } from '../../../shared/settings';
import {
  Button,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
  Textarea,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { vatHistoryQuery, type Client } from '../api/queries';
import { problemText } from '../lib/errors';
import { vatMessages } from '../lib/vat-messages';

const m = vatMessages.checker;

const TONE: Record<VatValidation['status'], StatusTone> = {
  valid: 'ok',
  invalid: 'bad',
  format_invalid: 'bad',
  unavailable: 'warn',
  error: 'warn',
};

function OverrideDialog({
  client,
  vatId,
  onClose,
  onSaved,
}: {
  client: Client;
  vatId: string;
  onClose: () => void;
  onSaved: (result: VatValidation) => void;
}) {
  const t = useT();
  const id = useId();
  const [status, setStatus] = useState<'valid' | 'invalid'>('valid');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    try {
      onSaved(
        await callOperation(client, vatOverride, { vat_id: vatId, status, note: note.trim() }),
      );
    } catch (error) {
      setProblem(problemText(error, t(m.failed)));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.overrideTitle)}
      description={t(m.overrideBody)}
      footer={
        <Button variant="primary" disabled={busy || note.trim() === ''} onClick={() => void save()}>
          {t(m.save)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <RadioGroup
          aria-label={vatId}
          value={status}
          onValueChange={(value) => {
            setStatus(value as typeof status);
          }}
        >
          {(['valid', 'invalid'] as const).map((value) => (
            <div key={value} className="flex items-center gap-2">
              <RadioGroupItem id={`${id}-${value}`} value={value} />
              <label htmlFor={`${id}-${value}`}>{t(m.status[value])}</label>
            </div>
          ))}
        </RadioGroup>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`}>{t(m.overrideNote)}</label>
          <Textarea
            id={`${id}-note`}
            rows={2}
            maxLength={500}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </div>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Result({ result }: { result: VatValidation }) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const facts = [
    { label: m.name, value: result.registered_name },
    { label: m.address, value: result.registered_address },
    { label: m.source, value: t(m.sources[result.source]) },
    { label: m.checkedAt, value: format.dateTime(result.checked_at) },
    { label: m.until, value: format.dateTime(result.expires_at) },
    // The reason VIES gave no answer is a technical code, not a note of staff.
    { label: m.note, value: result.source === 'manual' ? result.note : null },
  ];
  return (
    <div role="status" className="flex flex-col gap-3 text-sm">
      <p className="flex items-center gap-2">
        <span className="num font-medium">{result.vat_id}</span>
        <StatusBadge tone={TONE[result.status]}>{t(m.status[result.status])}</StatusBadge>
      </p>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1">
        {facts.map(({ label, value }) =>
          value === null ? null : (
            <div key={label.key} className="col-span-2 grid grid-cols-subgrid">
              <dt className="text-muted-fg">{t(label)}</dt>
              <dd className="whitespace-pre-line">{value}</dd>
            </div>
          ),
        )}
        {result.consultation_number === null ? null : (
          <div className="col-span-2 grid grid-cols-subgrid items-center">
            <dt className="text-muted-fg">{t(m.consultation)}</dt>
            <dd className="flex items-center gap-2">
              <span className="num">{result.consultation_number}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void navigator.clipboard.writeText(result.consultation_number ?? '').then(() => {
                    toast.show({ message: t(m.copied) });
                  });
                }}
              >
                {t(m.copy)}
              </Button>
            </dd>
          </div>
        )}
      </dl>
    </div>
  );
}

/** §12.6 VAT ID checker: asks the register now and shows the evidence kept for a VAT ID. */
export function VatChecker({ client, canOverride }: { client: Client; canOverride: boolean }) {
  const t = useT();
  const format = useFormat();
  const id = useId();
  const queryClient = useQueryClient();
  const [text, setText] = useState('');
  const [result, setResult] = useState<VatValidation | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [overriding, setOverriding] = useState(false);
  const history =
    useQuery({ ...vatHistoryQuery(client, result?.vat_id ?? ''), enabled: result !== null }).data
      ?.items ?? [];
  const show = async (next: VatValidation) => {
    setResult(next);
    await queryClient.invalidateQueries({
      queryKey: vatHistoryQuery(client, next.vat_id).queryKey,
    });
  };
  const check = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await show(await callOperation(client, vatValidate, { vat_id: text.trim() }));
    } catch (error) {
      setResult(null);
      setProblem(problemText(error, t(m.failed)));
    }
    setBusy(false);
  };
  return (
    <SettingsSection title={t(m.title)} description={t(m.help)}>
      <SettingsRow>
        <form
          className="flex max-w-md items-end gap-2 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void check();
          }}
        >
          <div className="flex flex-1 flex-col gap-1.5">
            <label htmlFor={id} className="font-medium">
              {t(m.label)}
            </label>
            <Input
              id={id}
              autoComplete="off"
              maxLength={32}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
            />
          </div>
          <Button type="submit" disabled={busy || text.trim().length < 3}>
            {t(m.run)}
          </Button>
        </form>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        {result === null ? null : <Result result={result} />}
        {result !== null && canOverride ? (
          <div>
            <Button
              size="sm"
              onClick={() => {
                setOverriding(true);
              }}
            >
              {t(m.override)}
            </Button>
          </div>
        ) : null}
      </SettingsRow>
      {history.length > 1 ? (
        <SettingsRow>
          <div className="flex flex-col gap-2 text-sm">
            <h3 className="font-medium">{t(m.history)}</h3>
            <ul aria-label={t(m.history)} className="flex flex-col gap-1">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-wrap items-center gap-3">
                  <span className="num">{format.dateTime(entry.checked_at)}</span>
                  <StatusBadge tone={TONE[entry.status]}>{t(m.status[entry.status])}</StatusBadge>
                  <span className="text-muted-fg">{t(m.sources[entry.source])}</span>
                </li>
              ))}
            </ul>
          </div>
        </SettingsRow>
      ) : null}
      {overriding && result !== null ? (
        <OverrideDialog
          client={client}
          vatId={result.vat_id}
          onClose={() => {
            setOverriding(false);
          }}
          onSaved={(next) => {
            setOverriding(false);
            void show(next);
          }}
        />
      ) : null}
    </SettingsSection>
  );
}
