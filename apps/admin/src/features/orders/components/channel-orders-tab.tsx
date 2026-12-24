import { ApiRequestError, callOperation } from '@commerce/api-client';
import { channelOrderSettingsUpdate, type ChannelOrderSettings } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import type { ChannelTabProps } from '../../channels';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Checkbox, Input, Select, Switch } from '../../../shared/ui';
import { channelOrderSettingsQuery } from '../api/queries';
import { settingsMessages as m } from '../lib/settings-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Settings = ChannelOrderSettings;
type Key = keyof typeof m.fields & keyof Settings;
type OptionKey = keyof typeof m.options;
type Field =
  | { key: Key; kind: 'switch'; help?: MessageDescriptor }
  | { key: Key; kind: 'select'; options: readonly (readonly [string, OptionKey])[] }
  /** A whole number; `nullable` fields are empty for "Never" / "Disabled". */
  | { key: Key; kind: 'number'; nullable?: MessageDescriptor }
  /** A decimal string (percent or money); `nullable` fields are empty for none. */
  | { key: Key; kind: 'decimal'; nullable?: boolean }
  | { key: Key; kind: 'offsets' }
  | { key: Key; kind: 'resolutions' };

const RESOLUTIONS = ['refund', 'store_credit', 'exchange'] as const;

/** §12.9 sections; fields that pick apps, carriers, warehouses or rules come with their slices. */
const SECTIONS: readonly { title: MessageDescriptor; fields: readonly Field[] }[] = [
  {
    title: m.sections.confirmation,
    fields: [
      { key: 'auto_confirm_orders', kind: 'switch' },
      { key: 'auto_confirm_requires_payment', kind: 'switch' },
      {
        key: 'hold_risk_level',
        kind: 'select',
        options: [
          ['none', 'none'],
          ['medium', 'medium'],
          ['high', 'high'],
        ],
      },
    ],
  },
  {
    title: m.sections.fulfillment,
    fields: [
      { key: 'fulfillment_requires_approval', kind: 'switch' },
      {
        key: 'use_pending_fulfillment_step',
        kind: 'switch',
        help: m.fields.use_pending_fulfillment_step_help,
      },
      { key: 'allow_unpaid_fulfillment', kind: 'switch' },
      { key: 'capture_on_fulfillment', kind: 'switch' },
      { key: 'mark_shipped_on_label_purchase', kind: 'switch' },
      { key: 'auto_fulfill_digital', kind: 'switch' },
      { key: 'auto_fulfill_gift_cards', kind: 'switch' },
      { key: 'auto_fulfill_services', kind: 'switch' },
    ],
  },
  {
    title: m.sections.payments,
    fields: [
      { key: 'allow_mark_as_paid', kind: 'switch' },
      { key: 'allow_unpaid_orders', kind: 'switch' },
      { key: 'unpaid_order_expiry_minutes', kind: 'number', nullable: m.never },
      { key: 'unpaid_reminder_offsets_minutes', kind: 'offsets' },
      { key: 'delete_expired_orders_after_days', kind: 'number', nullable: m.never },
    ],
  },
  {
    title: m.sections.drafts,
    fields: [
      { key: 'draft_order_expiry_days', kind: 'number', nullable: m.never },
      { key: 'draft_line_price_freeze_hours', kind: 'number' },
      { key: 'include_draft_order_in_voucher_usage', kind: 'switch' },
    ],
  },
  {
    title: m.sections.editing,
    fields: [
      { key: 'edit_window_minutes', kind: 'number', nullable: m.untilFulfilled },
      { key: 'allow_edit_after_payment', kind: 'switch' },
      {
        key: 'edit_additional_payment_mode',
        kind: 'select',
        options: [
          ['payment_link', 'payment_link'],
          ['charge_stored_method', 'charge_stored_method'],
          ['increase_authorization', 'increase_authorization'],
          ['manual', 'manual'],
        ],
      },
      {
        key: 'edit_refund_mode',
        kind: 'select',
        options: [
          ['auto_refund', 'auto_refund'],
          ['grant_only', 'grant_only'],
        ],
      },
    ],
  },
  {
    title: m.sections.selfService,
    fields: [{ key: 'customer_cancel_window_minutes', kind: 'number', nullable: m.disabled }],
  },
  {
    title: m.sections.returns,
    fields: [
      { key: 'allow_customer_returns', kind: 'switch' },
      { key: 'return_window_days', kind: 'number' },
      {
        key: 'return_window_anchor',
        kind: 'select',
        options: [
          ['delivered', 'delivered'],
          ['fulfilled', 'fulfilled'],
          ['placed', 'placed'],
        ],
      },
      { key: 'return_requires_approval', kind: 'switch' },
      { key: 'require_refund_reason', kind: 'switch' },
      { key: 'allowed_return_resolutions', kind: 'resolutions' },
      {
        key: 'return_shipping_paid_by',
        kind: 'select',
        options: [
          ['customer', 'customer'],
          ['merchant', 'merchant'],
          ['by_reason', 'by_reason'],
        ],
      },
      { key: 'return_shipping_fee_amount', kind: 'decimal', nullable: true },
      { key: 'restocking_fee_percent', kind: 'decimal' },
      { key: 'return_ship_by_days', kind: 'number' },
      { key: 'store_credit_bonus_percent', kind: 'decimal' },
    ],
  },
  {
    title: m.sections.invoices,
    fields: [
      {
        key: 'invoice_provider',
        kind: 'select',
        options: [
          ['none', 'invoice_none'],
          ['internal', 'internal'],
          ['app', 'app'],
          ['integration', 'integration'],
        ],
      },
      {
        key: 'auto_issue_invoice_on',
        kind: 'select',
        options: [
          ['never', 'never'],
          ['order_placed', 'order_placed'],
          ['order_paid', 'order_paid'],
          ['order_fulfilled', 'order_fulfilled'],
        ],
      },
      { key: 'auto_send_invoice', kind: 'switch' },
      {
        key: 'credit_note_on_refund',
        kind: 'select',
        options: [
          ['never', 'never'],
          ['auto', 'auto'],
          ['manual', 'credit_manual'],
        ],
      },
      { key: 'proforma_for_unpaid', kind: 'switch' },
    ],
  },
];

/** F18 §12.9: the Orders tab of a channel — its order, payment, edit, return and invoice policy. */
export function ChannelOrdersTab({ channel }: ChannelTabProps) {
  const router = useRouter();
  const { api } = router.options.context;
  const { environmentId } = storeRoute.useRouteContext();
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: settings } = useSuspenseQuery(
    channelOrderSettingsQuery(api, environmentId, channel.id),
  );
  // §12.9: the tab is edited with `orders:settings`, not with the channel's own write right.
  const writable = can(dashboard.permissions, 'orders:settings');
  // The key restarts the form from the saved row after a save or a reload.
  return <SettingsForm key={settings.version} settings={settings} writable={writable} />;
}

/** The form keeps text for number inputs so a field can be emptied while typing. */
type Draft = Record<string, unknown>;

const initialDraft = (settings: Settings): Draft =>
  Object.fromEntries(
    SECTIONS.flatMap((section) => section.fields).map((field) => {
      const value = settings[field.key];
      if (field.kind === 'number' || field.kind === 'decimal') {
        return [field.key, value === null ? '' : String(value)];
      }
      if (field.kind === 'offsets') return [field.key, (value as number[]).join(', ')];
      return [field.key, value];
    }),
  );

/** The update payload of a draft field, or `undefined` when its text is not a valid value. */
function payloadOf(field: Field, raw: unknown): unknown {
  if (field.kind === 'number') {
    const text = (raw as string).trim();
    if (text === '') return field.nullable ? null : undefined;
    const value = Number(text);
    return Number.isInteger(value) ? value : undefined;
  }
  if (field.kind === 'decimal') {
    const text = (raw as string).trim();
    if (text === '') return field.nullable ? null : undefined;
    return /^\d+(\.\d+)?$/.test(text) ? text : undefined;
  }
  if (field.kind === 'offsets') {
    const parts = (raw as string)
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    const values = parts.map(Number);
    return values.every((value) => Number.isInteger(value) && value > 0) ? values : undefined;
  }
  return raw;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function SettingsForm({ settings, writable }: { settings: Settings; writable: boolean }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...router.options.context.api, environmentId };
  const [draft, setDraft] = useState<Draft>(() => initialDraft(settings));
  const [problem, setProblem] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (key: Key, value: unknown) => {
    setSaved(false);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const fields = SECTIONS.flatMap((section) => section.fields);
  const changes: Record<string, unknown> = {};
  const invalid = new Set<string>();
  for (const field of fields) {
    const value = payloadOf(field, draft[field.key]);
    if (value === undefined) invalid.add(field.key);
    else if (!same(value, settings[field.key])) changes[field.key] = value;
  }
  // §12.9: "Reminders must be earlier than the expiry time" (the server checks it too).
  const expiryMinutes = payloadOf(
    { key: 'unpaid_order_expiry_minutes', kind: 'number', nullable: m.never },
    draft['unpaid_order_expiry_minutes'],
  ) as number | null | undefined;
  const offsets = payloadOf(
    { key: 'unpaid_reminder_offsets_minutes', kind: 'offsets' },
    draft['unpaid_reminder_offsets_minutes'],
  ) as number[] | undefined;
  const remindersLate =
    typeof expiryMinutes === 'number' &&
    offsets !== undefined &&
    offsets.some((offset) => offset >= expiryMinutes);

  const save = async () => {
    setProblem(null);
    setBusy(true);
    try {
      await callOperation(client, channelOrderSettingsUpdate, {
        channel_id: settings.channel_id,
        ...changes,
        // Version 0 is the defaults of a channel without a row: nothing to check yet.
        ...(settings.version > 0 ? { expected_version: settings.version } : {}),
      });
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: ['channel_order_settings.get'] });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'CONFLICT') setConflict(true);
      else setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(false);
    }
  };

  const label = (field: Field) => t(m.fields[field.key]);
  const control = (field: Field) => {
    const value = draft[field.key];
    switch (field.kind) {
      case 'switch':
        return (
          <label className="flex items-center gap-2">
            <Switch
              checked={value as boolean}
              disabled={!writable}
              onCheckedChange={(checked) => {
                set(field.key, checked);
              }}
            />
            <span>
              {label(field)}
              {field.help ? <span className="text-muted-fg block">{t(field.help)}</span> : null}
            </span>
          </label>
        );
      case 'select':
        return (
          <label className="flex flex-col gap-1">
            {label(field)}
            <Select
              disabled={!writable}
              value={value as string}
              onValueChange={(next) => {
                set(field.key, next);
              }}
              options={field.options.map(([option, message]) => ({
                value: option,
                label: t(m.options[message]),
              }))}
            />
          </label>
        );
      case 'number':
      case 'decimal':
      case 'offsets':
        return (
          <label className="flex flex-col gap-1">
            {label(field)}
            <Input
              inputMode={field.kind === 'number' ? 'numeric' : 'decimal'}
              disabled={!writable}
              aria-invalid={invalid.has(field.key) || (field.kind === 'offsets' && remindersLate)}
              placeholder={
                field.kind === 'number' && field.nullable ? t(field.nullable) : undefined
              }
              value={value as string}
              onChange={(event) => {
                set(field.key, event.target.value);
              }}
            />
          </label>
        );
      case 'resolutions': {
        const chosen = value as string[];
        return (
          <fieldset className="flex flex-col gap-1">
            <legend>{label(field)}</legend>
            {RESOLUTIONS.map((resolution) => (
              <label key={resolution} className="flex items-center gap-2">
                <Checkbox
                  checked={chosen.includes(resolution)}
                  disabled={!writable}
                  onCheckedChange={(checked) => {
                    set(
                      field.key,
                      RESOLUTIONS.filter((entry) =>
                        entry === resolution ? checked : chosen.includes(entry),
                      ),
                    );
                  }}
                />
                {t(m.options[resolution])}
              </label>
            ))}
          </fieldset>
        );
      }
    }
  };

  const dirty = Object.keys(changes).length > 0;
  return (
    <div className="flex max-w-3xl flex-col gap-4 p-6 text-sm">
      {writable ? null : <p className="text-muted-fg">{t(m.readOnly)}</p>}
      {SECTIONS.map((section) => (
        <section key={section.title.key} className="surface-card flex flex-col gap-3 p-5">
          <h3 className="font-medium">{t(section.title)}</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {section.fields.map((field) => (
              <div key={field.key}>{control(field)}</div>
            ))}
          </div>
        </section>
      ))}
      {remindersLate ? (
        <p role="alert" className="text-bad-fg">
          {t(m.reminderInvalid)}
        </p>
      ) : null}
      {conflict ? (
        <p role="alert" className="text-bad-fg flex items-center gap-2">
          {t(m.conflict)}
          <Button
            onClick={() => {
              void queryClient.invalidateQueries({ queryKey: ['channel_order_settings.get'] });
            }}
          >
            {t(m.reload)}
          </Button>
        </p>
      ) : null}
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg">
          {problem}
        </p>
      )}
      {saved ? <p role="status">{t(m.saved)}</p> : null}
      {writable ? (
        <div>
          <Button
            variant="primary"
            disabled={busy || !dirty || invalid.size > 0 || remindersLate}
            onClick={() => {
              void save();
            }}
          >
            {t(m.save)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
