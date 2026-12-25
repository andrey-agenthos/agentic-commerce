import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_ADJUST_REASON_VALUES,
  LOYALTY_ADJUST_BULK_MAX,
  loyaltyPointsAdjust,
  loyaltyPointsAdjustBulk,
  type LoyaltyMember,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  useToast,
} from '../../../shared/ui';
import { loyaltyLedgerQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
type Reason = (typeof LOYALTY_ADJUST_REASON_VALUES)[number];

/** A member whose bulk change was refused, with the error code. */
export type Refused = { member: LoyaltyMember; code: string };

/**
 * F20 §12.4 adjust points modal: +/−, points, reason, note, options and, for one member, the
 * balance preview. Several members (§12.3) get the same adjustment in packs of 100; `onBulkDone`
 * then answers who was refused.
 */
export function AdjustPointsDialog({
  environmentId,
  members,
  pointsName,
  onClose,
  onBulkDone,
}: {
  environmentId: string;
  members: readonly [LoyaltyMember, ...LoyaltyMember[]];
  pointsName: string;
  onClose: () => void;
  onBulkDone?: (refused: Refused[]) => void;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const member = members[0];
  const bulk = members.length > 1;
  // The same key on a second try: members already adjusted are not adjusted twice.
  const [batch] = useState(() => crypto.randomUUID());
  const [direction, setDirection] = useState<'add' | 'remove'>('add');
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState<Reason | ''>('');
  const [note, setNote] = useState('');
  const [notePublic, setNotePublic] = useState(false);
  const [immediately, setImmediately] = useState(true);
  const [expiresIn, setExpiresIn] = useState('');
  const [allowDebt, setAllowDebt] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const amount = Number(points);
  const valid =
    points.trim() !== '' && Number.isInteger(amount) && amount >= 1 && amount <= 1_000_000;
  const count = valid ? amount : 0;
  const signed = direction === 'add' ? count : -count;
  const spendable = Math.max(0, member.balance_available - member.balance_held);
  const short = !bulk && direction === 'remove' && !allowDebt && count > spendable;
  const preview = member.balance_available + (direction === 'add' && !immediately ? 0 : signed);
  const insufficient = t(m.adjust.insufficient, {
    available: format.number(spendable),
    pointsName,
  });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    if (!valid) {
      setProblem(t(m.adjust.pointsRange));
      return;
    }
    if (reason === '') {
      setProblem(t(m.adjust.reasonRequired));
      return;
    }
    if (reason === 'other' && note.trim().length < 10) {
      setProblem(t(m.adjust.noteRequired));
      return;
    }
    const days = Number(expiresIn);
    const hasExpiry = direction === 'add' && expiresIn.trim() !== '';
    if (hasExpiry && !(Number.isInteger(days) && days >= 1 && days <= 3650)) {
      setProblem(t(m.adjust.expiresRange));
      return;
    }
    if (short) {
      setProblem(insufficient);
      return;
    }
    try {
      const change = {
        points: signed,
        reason_code: reason,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
        is_note_public: notePublic,
        available_immediately: direction === 'remove' || immediately,
        ...(hasExpiry ? { expires_in_days: days } : {}),
        allow_debt: direction === 'remove' && allowDebt,
      };
      if (bulk) {
        const refused: Refused[] = [];
        for (let start = 0; start < members.length; start += LOYALTY_ADJUST_BULK_MAX) {
          const pack = members.slice(start, start + LOYALTY_ADJUST_BULK_MAX);
          const answer = await callOperation({ ...api, environmentId }, loyaltyPointsAdjustBulk, {
            items: pack.map((entry) => ({
              ...change,
              customer_id: entry.customer_id,
              idempotency_key: `bulk:${batch}:${entry.id}`,
            })),
          });
          for (const result of answer.results) {
            const entry = pack[result.index];
            if (entry && result.error) refused.push({ member: entry, code: result.error.code });
          }
        }
        await queryClient.invalidateQueries();
        onBulkDone?.(refused);
        return;
      }
      const result = await callOperation({ ...api, environmentId }, loyaltyPointsAdjust, {
        ...change,
        customer_id: member.customer_id,
      });
      show({
        message: t(m.adjust.done, { balance: format.number(result.balance_after.available) }),
      });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      const found = problemOf(error);
      setProblem(
        found.code === 'LOYALTY_INSUFFICIENT_POINTS'
          ? insufficient
          : (found.message ?? t(m.failed)),
      );
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={bulk ? t(m.bulk.adjustTitle, { count: members.length }) : t(m.adjust.title)}
    >
      <form
        className="flex flex-col gap-3"
        data-testid="loyalty-adjust"
        noValidate
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div className="grid grid-cols-2 items-end gap-3">
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm">{t(m.adjust.direction)}</legend>
            <RadioGroup
              aria-label={t(m.adjust.direction)}
              className="flex-row gap-4"
              value={direction}
              onValueChange={(value) => {
                setDirection(value === 'remove' ? 'remove' : 'add');
              }}
            >
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="add" />
                {t(m.adjust.add)}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <RadioGroupItem value="remove" />
                {t(m.adjust.remove)}
              </label>
            </RadioGroup>
          </fieldset>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.adjust.points)}
            <Input
              inputMode="numeric"
              aria-invalid={points.trim() !== '' && !valid}
              value={points}
              onChange={(event) => {
                setPoints(event.target.value);
              }}
            />
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.reason)}
          <Select
            aria-label={t(m.adjust.reason)}
            required
            placeholder={t(m.adjust.choose)}
            value={reason}
            onValueChange={(value) => {
              setReason(LOYALTY_ADJUST_REASON_VALUES.find((entry) => entry === value) ?? '');
            }}
            options={LOYALTY_ADJUST_REASON_VALUES.map((value) => ({
              value,
              label: t(m.adjust.reasonLabel[value]),
            }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.adjust.note)}
          <Input
            maxLength={500}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={notePublic} onCheckedChange={setNotePublic} />
          {t(m.adjust.notePublic)}
        </label>
        {direction === 'add' ? (
          <div className="grid grid-cols-2 items-end gap-3">
            <label className="flex h-8 items-center gap-2 text-sm">
              <Switch checked={immediately} onCheckedChange={setImmediately} />
              {t(m.adjust.immediately)}
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.adjust.expiresInDays)}
              <Input
                inputMode="numeric"
                value={expiresIn}
                onChange={(event) => {
                  setExpiresIn(event.target.value);
                }}
              />
            </label>
          </div>
        ) : (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={allowDebt} onCheckedChange={setAllowDebt} />
            {t(m.adjust.allowDebt)}
          </label>
        )}
        {bulk ? null : (
          <p className="text-muted-fg text-sm" data-testid="loyalty-adjust-preview">
            {t(m.adjust.preview, { balance: format.number(preview) })}
          </p>
        )}
        {short ? <p className="text-bad-fg text-sm">{insufficient}</p> : null}
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.adjust.submit)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** F20 §12.4 ledger: the points movements of a member, newest first. */
export function LedgerDialog({
  environmentId,
  member,
  onClose,
}: {
  environmentId: string;
  member: LoyaltyMember;
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const ledger = useInfiniteQuery(loyaltyLedgerQuery(api, environmentId, member.id));
  const rows = ledger.data?.pages.flatMap((page) => page.items) ?? [];
  const reasonOf = (code: string | null) =>
    code !== null && (LOYALTY_ADJUST_REASON_VALUES as readonly string[]).includes(code)
      ? t(m.adjust.reasonLabel[code as Reason])
      : (code ?? '');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.ledger.title)}
    >
      {ledger.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.ledger.empty)}</p>
      ) : (
        <table className="w-full text-sm" data-testid="loyalty-ledger">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.ledger.column.date)}</th>
              <th className="py-1 font-normal">{t(m.ledger.column.type)}</th>
              <th className="py-1 text-right font-normal">{t(m.ledger.column.points)}</th>
              <th className="py-1 font-normal">{t(m.ledger.column.reason)}</th>
              <th className="py-1 text-right font-normal">{t(m.ledger.column.balance)}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-border border-t">
                <td className="py-1.5">{format.dateTime(row.occurred_at)}</td>
                <td className="py-1.5">{t(m.ledger.type[row.entry_type])}</td>
                <td
                  className={`num py-1.5 text-right ${row.points < 0 ? 'text-bad-fg' : 'text-ok-fg'}`}
                >
                  {format.number(row.points)}
                </td>
                <td className="py-1.5">{reasonOf(row.reason_code)}</td>
                <td className="num py-1.5 text-right">
                  {format.number(row.balance_after_available)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {ledger.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void ledger.fetchNextPage();
            }}
          >
            {t(m.members.loadMore)}
          </Button>
        </div>
      ) : null}
    </Dialog>
  );
}
