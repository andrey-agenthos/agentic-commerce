import type { ApiClientOptions } from '@commerce/api-client';
import { SETTING_TEXTS, type ExitCondition, type JourneyVersion } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { automationSettingsQuery } from '../../messaging-settings';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select } from '../../../shared/ui';
import { environmentParams } from '../lib/params';
import { editorMessages as m } from '../lib/editor-messages';

const EMAIL = { property: 'channel', operator: 'eq', value: 'email' } as const;

/** The stops the editor can switch on and off; anything else is kept as it is. */
const STOPS = [
  { event: 'order.created', where: [], label: m.stopOrder },
  { event: 'order.cancelled', where: [], label: m.stopCancelled },
  { event: 'order.return.received', where: [], label: m.stopReturned },
  {
    event: 'messaging.consent.changed',
    where: [EMAIL, { property: 'new_status', operator: 'eq', value: 'unsubscribed' }],
    label: m.stopUnsubscribed,
  },
] as const;

const same = (a: ExitCondition, stop: (typeof STOPS)[number]) =>
  a.event === stop.event &&
  JSON.stringify(a.where.map((w) => [w.property, w.operator, w.value]).sort()) ===
    JSON.stringify(stop.where.map((w) => [w.property, w.operator, w.value]).sort());

export type AutomationSettingsChange = {
  re_entry_policy: JourneyVersion['re_entry_policy'];
  re_entry_cooldown_seconds: number | null;
  exit_conditions: ExitCondition[];
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  version: JourneyVersion;
  disabled: boolean;
  messaging: boolean;
  onSave: (change: AutomationSettingsChange) => void;
};

const POLICIES = ['never', 'after_cooldown', 'always'] as const;
const POLICY_TEXT = {
  never: SETTING_TEXTS.how_often_once,
  after_cooldown: SETTING_TEXTS.how_often_after,
  always: SETTING_TEXTS.how_often_always,
};

/** How often, when to stop early and sending hours: settings of the automation, not steps (§12.0.3). */
export function SettingsPanel(props: Props) {
  const t = useT();
  const { version, disabled } = props;
  const params = useParams({ strict: false, select: environmentParams });
  const [policy, setPolicy] = useState(version.re_entry_policy);
  const [days, setDays] = useState(
    String(Math.max(1, Math.round((version.re_entry_cooldown_seconds ?? 7 * 86_400) / 86_400))),
  );
  const [stops, setStops] = useState(() =>
    STOPS.map((stop) => version.exit_conditions.some((item) => same(item, stop))),
  );
  const others = version.exit_conditions.filter((item) => !STOPS.some((stop) => same(item, stop)));
  const settings = useQuery({
    ...automationSettingsQuery(props.client, props.environmentId),
    enabled: props.messaging,
  });
  const quiet = settings.data?.quiet_hours.email;
  const count = Number(days);
  const valid =
    policy !== 'after_cooldown' || (Number.isInteger(count) && count >= 1 && count <= 365);
  return (
    <form
      className="flex flex-col gap-5 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        props.onSave({
          re_entry_policy: policy,
          re_entry_cooldown_seconds: policy === 'after_cooldown' ? count * 86_400 : null,
          exit_conditions: [
            ...STOPS.filter((_, index) => stops[index]).map((stop) => ({
              type: 'event' as const,
              event: stop.event,
              where: stop.where.map((w) => ({ ...w })),
            })),
            ...others,
          ],
        });
      }}
    >
      <div className="flex flex-col gap-2">
        <span className="font-medium">{t(SETTING_TEXTS.how_often)}</span>
        <Select
          aria-label={t(SETTING_TEXTS.how_often)}
          disabled={disabled}
          value={policy}
          onValueChange={(value) => {
            setPolicy(POLICIES.find((name) => name === value) ?? 'never');
          }}
          options={POLICIES.map((value) => ({ value, label: t(POLICY_TEXT[value]) }))}
        />
        {policy === 'after_cooldown' ? (
          <label className="flex flex-col gap-1">
            {t(m.howOftenDays)}
            <Input
              type="number"
              min={1}
              max={365}
              className="num w-32!"
              disabled={disabled}
              value={days}
              onChange={(event) => {
                setDays(event.target.value);
              }}
            />
          </label>
        ) : null}
      </div>
      <fieldset disabled={disabled} className="flex flex-col gap-2">
        <legend className="pb-2 font-medium">{t(SETTING_TEXTS.stop_early_when)}</legend>
        {STOPS.map((stop, index) => (
          <label key={stop.event} className="flex items-center gap-2">
            <Checkbox
              checked={stops[index]}
              disabled={disabled}
              onCheckedChange={(checked) => {
                setStops(stops.map((on, at) => (at === index ? checked : on)));
              }}
            />
            {t(stop.label)}
          </label>
        ))}
        {others.length > 0 ? (
          <p className="text-muted-fg text-xs">{t(m.stopOther, { count: others.length })}</p>
        ) : null}
      </fieldset>
      {disabled ? null : (
        <Button type="submit" variant="primary" className="self-start" disabled={!valid}>
          {t(m.apply)}
        </Button>
      )}
      {quiet ? (
        <div className="border-border flex flex-col gap-1 border-t pt-4">
          <span className="font-medium">{t(SETTING_TEXTS.sending_hours)}</span>
          <span className="num">
            {quiet.enabled ? `${quiet.end}–${quiet.start}` : t(m.anyTime)}
          </span>
          <p className="text-muted-fg text-xs">{t(m.sendingHoursHint)}</p>
          <Link
            to="/$orgSlug/$storeSlug/$envSlug/settings/messaging"
            params={params}
            search={{ tab: 'limits' }}
            className="underline underline-offset-4"
          >
            {t(m.changeSendingHours)}
          </Link>
        </div>
      ) : null}
    </form>
  );
}
