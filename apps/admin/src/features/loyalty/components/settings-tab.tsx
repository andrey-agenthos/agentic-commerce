import { callOperation } from '@commerce/api-client';
import {
  loyaltyProgramChannelDelete,
  loyaltyProgramChannelUpsert,
  loyaltyProgramUpdate,
  type LoyaltyProgram,
  type LoyaltyProgramChannel,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  Select,
  StatusBadge,
  Switch,
  useToast,
} from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import {
  availabilityPatch,
  availabilityProblems,
  balancePatch,
  balanceProblems,
  basicsPatch,
  basicsProblems,
  draftOf,
  earningPatch,
  earningProblems,
  type DraftProblem,
  type ProgramDraft,
  type ProgramPatch,
} from '../lib/program-draft';
import {
  AvailabilityFields,
  BalanceFields,
  BasicsFields,
  EarningFields,
  ProblemList,
  returnTone,
} from './program-fields';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;
type Channel = { id: string; name: string; currency: string };

/** F20 §12 Settings: the program sections of §12.1 and the earning / value of each channel. */
export function SettingsTab({
  environmentId,
  program,
  channels,
  canWrite,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  channels: readonly Channel[];
  canWrite: boolean;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [editing, setEditing] = useState<{
    channel: Channel;
    row: LoyaltyProgramChannel | null;
  } | null>(null);
  const [removing, setRemoving] = useState<Channel | null>(null);
  const [adding, setAdding] = useState('');
  const editable = canWrite && program.status !== 'archived';
  const nameOf = (id: string) => channels.find((channel) => channel.id === id)?.name ?? id;
  const unused = channels.filter(
    (channel) => !program.channels.some((row) => row.channel_id === channel.id),
  );

  const remove = async (channel: Channel) => {
    try {
      await callOperation(client, loyaltyProgramChannelDelete, { channel_id: channel.id });
      show({ message: t(m.settings.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <ProgramSections environmentId={environmentId} program={program} editable={editable} />
      <TranslationsLink entityType="loyalty_program" entityId={program.id} />
      <section className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{t(m.settings.channels)}</h2>
        {program.channels.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.settings.channelsEmpty)}</p>
        ) : (
          <table className="w-full text-sm" data-testid="loyalty-channels">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.settings.column.channel)}</th>
                <th className="py-1 font-normal">{t(m.settings.column.earn)}</th>
                <th className="py-1 font-normal">{t(m.settings.column.value)}</th>
                <th className="py-1 font-normal">{t(m.settings.column.returnRate)}</th>
                <th className="py-1 font-normal">{t(m.settings.column.enabled)}</th>
                <th className="py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {program.channels.map((row) => {
                const percent = Number(row.return_rate_percent);
                const channel = {
                  id: row.channel_id,
                  name: nameOf(row.channel_id),
                  currency: row.currency,
                };
                return (
                  <tr key={row.channel_id} className="border-border border-t">
                    <td className="py-1.5">{channel.name}</td>
                    <td className="num py-1.5">
                      {t(m.settings.earnRate, {
                        points: row.earn_points_per_unit,
                        currency: row.currency,
                      })}
                    </td>
                    <td className="num py-1.5">
                      {t(m.settings.pointValueOf, {
                        amount: row.point_value_amount,
                        currency: row.currency,
                      })}
                    </td>
                    <td className="py-1.5">
                      <StatusBadge tone={returnTone(percent)}>
                        {percent > 10
                          ? t(m.settings.highCost)
                          : t(m.settings.returnPercent, { value: row.return_rate_percent })}
                      </StatusBadge>
                    </td>
                    <td className="py-1.5">
                      <StatusBadge tone={row.is_enabled ? 'ok' : 'neutral'}>
                        {t(row.is_enabled ? m.status.active : m.status.paused)}
                      </StatusBadge>
                    </td>
                    <td className="flex justify-end gap-2 py-1.5">
                      {editable ? (
                        <>
                          <Button
                            onClick={() => {
                              setEditing({ channel, row });
                            }}
                          >
                            {t(m.settings.editChannel)}
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setRemoving(channel);
                            }}
                          >
                            {t(m.settings.remove)}
                          </Button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {editable && unused.length > 0 ? (
          <div className="flex items-center gap-2">
            <div className="w-56">
              <Select
                aria-label={t(m.settings.channel)}
                value={adding}
                placeholder={t(m.settings.channel)}
                onValueChange={setAdding}
                options={unused.map((channel) => ({ value: channel.id, label: channel.name }))}
              />
            </div>
            <Button
              disabled={adding === ''}
              onClick={() => {
                const channel = unused.find((entry) => entry.id === adding);
                if (channel) setEditing({ channel, row: null });
              }}
            >
              {t(m.settings.addChannel)}
            </Button>
          </div>
        ) : null}
      </section>
      {editing === null ? null : (
        <ChannelDialog
          environmentId={environmentId}
          channel={editing.channel}
          row={editing.row}
          onClose={() => {
            setEditing(null);
            setAdding('');
          }}
        />
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.settings.removeTitle, { channel: removing?.name ?? '' })}
        body={t(m.settings.removeBody)}
        confirmLabel={t(m.settings.remove)}
        destructive
        onConfirm={() => {
          const channel = removing;
          setRemoving(null);
          if (channel) void remove(channel);
        }}
      />
    </div>
  );
}

type SectionProps = { environmentId: string; program: LoyaltyProgram; editable: boolean };
type FieldGroup = (props: {
  draft: ProgramDraft;
  set: (patch: Partial<ProgramDraft>) => void;
  disabled?: boolean;
}) => ReactNode;

/** One Settings section: a §12.1 field group over its own draft, saved with the version guard. */
function ProgramSection({
  environmentId,
  program,
  editable,
  title,
  testId,
  fields: Fields,
  check,
  patch,
}: SectionProps & {
  title: string;
  testId: string;
  fields: FieldGroup;
  check: (draft: ProgramDraft) => DraftProblem[];
  patch: (draft: ProgramDraft) => ProgramPatch;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [draft, setDraft] = useState(() => draftOf(program));
  const [problems, setProblems] = useState<DraftProblem[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const found = check(draft);
    setProblems(found);
    if (found.length > 0) return;
    try {
      await callOperation({ ...api, environmentId }, loyaltyProgramUpdate, {
        ...patch(draft),
        expected_version: program.version,
      });
      show({ message: t(m.settings.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  return (
    <form
      className="flex max-w-2xl flex-col gap-3"
      data-testid={testId}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      <Fields
        draft={draft}
        set={(change) => {
          setDraft((current) => ({ ...current, ...change }));
        }}
        disabled={!editable}
      />
      <ProblemList problems={problems} />
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
      {editable ? (
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.settings.save)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

/** The program settings sections of §12.1 that stay editable after launch. */
function ProgramSections(props: SectionProps) {
  const t = useT();
  return (
    <>
      <ProgramSection
        {...props}
        title={t(m.settings.basics)}
        testId="loyalty-basics"
        fields={BasicsFields}
        check={basicsProblems}
        patch={basicsPatch}
      />
      <ProgramSection
        {...props}
        title={t(m.sections.earning)}
        testId="loyalty-earning"
        fields={EarningFields}
        check={(draft) => earningProblems(draft, [])}
        patch={earningPatch}
      />
      <ProgramSection
        {...props}
        title={t(m.sections.availability)}
        testId="loyalty-availability"
        fields={AvailabilityFields}
        check={availabilityProblems}
        patch={availabilityPatch}
      />
      <ProgramSection
        {...props}
        title={t(m.sections.balances)}
        testId="loyalty-balances"
        fields={BalanceFields}
        check={balanceProblems}
        patch={balancePatch}
      />
    </>
  );
}

function ChannelDialog({
  environmentId,
  channel,
  row,
  onClose,
}: {
  environmentId: string;
  channel: Channel;
  row: LoyaltyProgramChannel | null;
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [earn, setEarn] = useState(row?.earn_points_per_unit ?? '1');
  const [value, setValue] = useState(row?.point_value_amount ?? '0.01');
  const [minRedeem, setMinRedeem] = useState(String(row?.min_redeem_points ?? 0));
  const [maxPercent, setMaxPercent] = useState(row?.max_redeem_percent_of_order ?? '100');
  const [enabled, setEnabled] = useState(row?.is_enabled ?? true);
  const [redemption, setRedemption] = useState(row?.is_redemption_enabled ?? true);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      await callOperation({ ...api, environmentId }, loyaltyProgramChannelUpsert, {
        channel_id: channel.id,
        earn_points_per_unit: earn.trim(),
        point_value_amount: value.trim(),
        min_redeem_points: Number(minRedeem),
        max_redeem_percent_of_order: maxPercent.trim(),
        is_enabled: enabled,
        is_redemption_enabled: redemption,
      });
      show({ message: t(m.settings.saved) });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.settings.channelTitle, { channel: channel.name })}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            {t(m.settings.earnPoints)}
            <Input
              required
              inputMode="decimal"
              value={earn}
              onChange={(event) => {
                setEarn(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.setup.pointValue)}
            <Input
              required
              inputMode="decimal"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.settings.minRedeem)}
            <Input
              required
              type="number"
              min={0}
              value={minRedeem}
              onChange={(event) => {
                setMinRedeem(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.settings.maxPercent)}
            <Input
              required
              inputMode="decimal"
              value={maxPercent}
              onChange={(event) => {
                setMaxPercent(event.target.value);
              }}
            />
          </label>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={enabled} onCheckedChange={setEnabled} />
          {t(m.settings.channelEnabled)}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={redemption} onCheckedChange={setRedemption} />
          {t(m.settings.redemptionEnabled)}
        </label>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        <div className="flex justify-end">
          <Button type="submit" variant="primary">
            {t(m.settings.save)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
