import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  ALERT_GROUPS,
  staffNotificationPreferenceReset,
  staffNotificationPreferenceTest,
  staffNotificationPreferenceUpdate,
  type StaffAlertTypeView,
  type StaffNotificationPreference,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DatePicker,
  Input,
  PageHeader,
  Select,
  SurfaceCanvas,
  Tooltip,
} from '../../../shared/ui';
import { staffAlertTypesQuery, staffPreferencesQuery } from '../api/queries';
import { staffAlertMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Patch = Partial<
  Omit<StaffNotificationPreference, 'alert_type' | 'is_default' | 'updated_at' | 'channel_ids'>
>;

type ConfigFieldProps = {
  alert: StaffAlertTypeView;
  keyName: string;
  value: unknown;
  onSave: (config: Record<string, unknown>) => void;
  current: Record<string, unknown>;
};

const HOURS = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
const MINUTES = ['00', '15', '30', '45'];

function parts(iso: string | null) {
  if (iso === null) return { date: '', hour: '09', minute: '00' };
  const at = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`,
    hour: pad(at.getHours()),
    minute: pad(at.getMinutes()),
  };
}

type MutedUntilProps = {
  label: string;
  value: string | null;
  onSave: (next: string | null) => void;
};

function MutedUntil({ label, value, onSave }: MutedUntilProps) {
  const current = parts(value);
  const minutes = MINUTES.includes(current.minute) ? MINUTES : [...MINUTES, current.minute].sort();
  const commit = (next: Partial<typeof current>) => {
    const merged = { ...current, ...next };
    if (merged.date === '') {
      if (value !== null) onSave(null);
      return;
    }
    const iso = new Date(`${merged.date}T${merged.hour}:${merged.minute}`).toISOString();
    if (iso !== value) onSave(iso);
  };
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <DatePicker
        className="w-36"
        aria-label={label}
        value={current.date}
        onChange={(date) => {
          commit({ date });
        }}
      />
      <Select
        className="w-16"
        aria-label={label}
        value={current.hour}
        onValueChange={(hour) => {
          commit({ hour });
        }}
        options={HOURS.map((hour) => ({ value: hour, label: hour }))}
      />
      <Select
        className="w-16"
        aria-label={label}
        value={current.minute}
        onValueChange={(minute) => {
          commit({ minute });
        }}
        options={minutes.map((minute) => ({ value: minute, label: minute }))}
      />
    </div>
  );
}

function ConfigField({ alert, keyName, value, onSave, current }: ConfigFieldProps) {
  const t = useT();
  const kind = alert.config[keyName];
  const label = m.config[keyName] ? t(m.config[keyName]) : keyName;
  const id = `snp-${alert.key}-${keyName}`;
  if (kind === 'bool') {
    return (
      <label className="flex items-center gap-1 text-xs" htmlFor={id}>
        <Checkbox
          id={id}
          checked={value === true}
          onCheckedChange={(checked) => {
            onSave({ ...current, [keyName]: checked });
          }}
        />
        {label}
      </label>
    );
  }
  if (kind !== 'money' && kind !== 'int') return null;
  return (
    <label className="flex items-center gap-1 text-xs" htmlFor={id}>
      {label}
      <Input
        id={id}
        className="w-24"
        defaultValue={typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
        onBlur={(event) => {
          const text = event.target.value.trim();
          const kept = Object.fromEntries(
            Object.entries(current).filter(([name]) => name !== keyName),
          );
          onSave(text === '' ? kept : { ...kept, [keyName]: kind === 'int' ? Number(text) : text });
        }}
      />
    </label>
  );
}

/** F05 §12.15 Staff alerts: what each alert does for me, per channel of delivery. */
export function NotificationsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: types } = useSuspenseQuery(staffAlertTypesQuery(api, environmentId));
  const { data: prefs } = useSuspenseQuery(staffPreferencesQuery(api, environmentId));
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const key = staffPreferencesQuery(api, environmentId).queryKey;

  const failure = (error: unknown) => {
    setMessage({
      kind: 'error',
      text: error instanceof ApiRequestError ? error.message : t(m.failed),
    });
  };
  const save = useMutation({
    mutationFn: (change: { alert_type: string } & Patch) =>
      callOperation(client, staffNotificationPreferenceUpdate, { items: [change] }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: key }),
    onError: failure,
  });
  const reset = useMutation({
    mutationFn: () => callOperation(client, staffNotificationPreferenceReset, {}),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: key });
      setMessage({ kind: 'ok', text: t(m.resetDone) });
    },
    onError: failure,
  });
  const test = useMutation({
    mutationFn: (alertType: string) =>
      callOperation(client, staffNotificationPreferenceTest, {
        alert_type: alertType,
        delivery: 'in_app',
      }),
    onSuccess: (result) => {
      setMessage({
        kind: result.sent ? 'ok' : 'error',
        text: t(result.sent ? m.testSent : m.testNotSent),
      });
    },
    onError: failure,
  });

  const change = (alertType: string, patch: Patch) => {
    setMessage(null);
    save.mutate({ alert_type: alertType, ...patch });
  };
  const byKey = new Map(prefs.items.map((item) => [item.alert_type, item]));
  const visible = types.items.filter((alert) => alert.user_has_permission);

  return (
    <SurfaceCanvas>
      <PageHeader
        title={t(m.title)}
        actions={
          <Button
            disabled={reset.isPending}
            onClick={() => {
              setMessage(null);
              reset.mutate();
            }}
          >
            {t(m.reset)}
          </Button>
        }
      />
      {message ? (
        <p
          role={message.kind === 'error' ? 'alert' : 'status'}
          className={`px-6 pt-4 text-sm ${message.kind === 'error' ? 'text-bad-fg' : ''}`}
        >
          {message.text}
        </p>
      ) : null}
      <div className="flex flex-col gap-4 p-6">
        {visible.length === 0 ? <p className="text-muted-fg text-sm">{t(m.noRows)}</p> : null}
        {ALERT_GROUPS.map((group) => {
          const alerts = visible.filter((alert) => alert.group === group);
          if (alerts.length === 0) return null;
          return (
            <section key={group} className="surface-card overflow-x-auto p-5">
              <h2 className="mb-2 text-sm font-semibold">{t(m.groups[group] ?? m.title)}</h2>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-fg text-left">
                    <th scope="col">{t(m.columns.alert)}</th>
                    <th scope="col">{t(m.columns.inApp)}</th>
                    <th scope="col">{t(m.columns.email)}</th>
                    <th scope="col">{t(m.columns.slack)}</th>
                    <th scope="col">{t(m.columns.delivery)}</th>
                    <th scope="col">{t(m.columns.muted)}</th>
                    <th scope="col">{t(m.columns.settings)}</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {alerts.map((alert) => {
                    const pref = byKey.get(alert.key);
                    const name = m.alerts[alert.key]
                      ? t(m.alerts[alert.key] ?? m.title)
                      : alert.key;
                    if (!pref) return null;
                    return (
                      <tr key={alert.key} className="border-border border-t align-top">
                        <th scope="row" className="py-2 text-left font-medium">
                          {name}
                        </th>
                        <td>
                          <Checkbox
                            aria-label={`${name}: ${t(m.columns.inApp)}`}
                            checked={pref.in_app}
                            onCheckedChange={(checked) => {
                              change(alert.key, { in_app: checked });
                            }}
                          />
                        </td>
                        <td>
                          <Checkbox
                            aria-label={`${name}: ${t(m.columns.email)}`}
                            checked={pref.email}
                            onCheckedChange={(checked) => {
                              change(alert.key, { email: checked });
                            }}
                          />
                        </td>
                        <td>
                          <Tooltip content={t(m.slackHint)}>
                            <span className="inline-flex">
                              <Checkbox
                                aria-label={`${name}: ${t(m.columns.slack)}`}
                                checked={pref.slack}
                                disabled={pref.slack_target === null}
                                onCheckedChange={(checked) => {
                                  change(alert.key, { slack: checked });
                                }}
                              />
                            </span>
                          </Tooltip>
                        </td>
                        <td>
                          <Select
                            className="w-40"
                            aria-label={`${name}: ${t(m.columns.delivery)}`}
                            value={pref.delivery}
                            onValueChange={(value) => {
                              change(alert.key, {
                                delivery: value as StaffNotificationPreference['delivery'],
                              });
                            }}
                            options={(['immediate', 'hourly_digest', 'daily_digest'] as const).map(
                              (delivery) => ({ value: delivery, label: t(m.deliveries[delivery]) }),
                            )}
                          />
                        </td>
                        <td>
                          <MutedUntil
                            label={`${name}: ${t(m.columns.muted)}`}
                            value={pref.muted_until}
                            onSave={(next) => {
                              change(alert.key, { muted_until: next });
                            }}
                          />
                        </td>
                        <td className="flex flex-col gap-1">
                          {Object.keys(alert.config).map((name_) => (
                            <ConfigField
                              key={name_}
                              alert={alert}
                              keyName={name_}
                              value={pref.config[name_]}
                              current={pref.config}
                              onSave={(config) => {
                                change(alert.key, { config });
                              }}
                            />
                          ))}
                        </td>
                        <td>
                          <Button
                            disabled={test.isPending}
                            onClick={() => {
                              setMessage(null);
                              test.mutate(alert.key);
                            }}
                          >
                            {t(m.sendTest)}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          );
        })}
      </div>
    </SurfaceCanvas>
  );
}
