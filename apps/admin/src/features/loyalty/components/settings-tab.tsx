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
import { useState, type SubmitEvent } from 'react';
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
  type StatusTone,
} from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';

const m = loyaltyMessages;
type Channel = { id: string; name: string; currency: string };
type Expiry = LoyaltyProgram['expiry_policy'];

/** §12.1 step 2: green up to 5 %, amber up to 10 %, red above ("High cost"). */
function returnTone(percent: number): StatusTone {
  if (percent > 10) return 'bad';
  if (percent > 5) return 'warn';
  return 'ok';
}

/** F20 §12 Settings: the program basics and the earning / value of each channel. */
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
      <BasicsForm environmentId={environmentId} program={program} editable={editable} />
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

function BasicsForm({
  environmentId,
  program,
  editable,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  editable: boolean;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [name, setName] = useState(program.name);
  const [pointsName, setPointsName] = useState(program.points_name);
  const [singular, setSingular] = useState(program.points_name_singular);
  const [mode, setMode] = useState(program.enrollment_mode);
  const [expiry, setExpiry] = useState<Expiry>(program.expiry_policy);
  const [months, setMonths] = useState(
    String(
      (program.expiry_policy === 'inactivity'
        ? program.inactivity_months
        : program.expiry_months) ?? 12,
    ),
  );
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const count = Number(months);
    try {
      await callOperation({ ...api, environmentId }, loyaltyProgramUpdate, {
        name: name.trim(),
        points_name: pointsName.trim(),
        points_name_singular: singular.trim(),
        enrollment_mode: mode,
        expiry_policy: expiry,
        ...(expiry === 'fixed_lot' ? { expiry_months: count } : {}),
        ...(expiry === 'inactivity' ? { inactivity_months: count } : {}),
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
      className="flex max-w-lg flex-col gap-3"
      data-testid="loyalty-basics"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <h2 className="text-sm font-semibold">{t(m.settings.basics)}</h2>
      <label className="flex flex-col gap-1 text-sm">
        {t(m.setup.name)}
        <Input
          required
          disabled={!editable}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setup.pointsName)}
          <Input
            required
            disabled={!editable}
            value={pointsName}
            onChange={(event) => {
              setPointsName(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.setup.pointsNameSingular)}
          <Input
            required
            disabled={!editable}
            value={singular}
            onChange={(event) => {
              setSingular(event.target.value);
            }}
          />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        {t(m.setup.enrollment)}
        <Select
          aria-label={t(m.setup.enrollment)}
          disabled={!editable}
          value={mode}
          onValueChange={(value) => {
            setMode(value as typeof mode);
          }}
          options={[
            { value: 'automatic', label: t(m.setup.enrollmentAutomatic) },
            { value: 'opt_in', label: t(m.setup.enrollmentOptIn) },
          ]}
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t(m.settings.expiry)}
          <Select
            aria-label={t(m.settings.expiry)}
            disabled={!editable}
            value={expiry}
            onValueChange={(value) => {
              setExpiry(value as Expiry);
            }}
            options={[
              { value: 'none', label: t(m.settings.expiryNone) },
              { value: 'fixed_lot', label: t(m.settings.expiryFixed) },
              { value: 'inactivity', label: t(m.settings.expiryInactivity) },
            ]}
          />
        </label>
        {expiry === 'none' ? null : (
          <label className="flex flex-col gap-1 text-sm">
            {t(m.settings.expiryMonths)}
            <Input
              required
              type="number"
              min={1}
              max={expiry === 'fixed_lot' ? 120 : 60}
              disabled={!editable}
              value={months}
              onChange={(event) => {
                setMonths(event.target.value);
              }}
            />
          </label>
        )}
      </div>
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
