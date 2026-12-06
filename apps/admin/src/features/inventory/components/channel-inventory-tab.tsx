import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  channelInventorySettingsUpdate,
  channelWarehouseAssign,
  channelWarehouseReorder,
  channelWarehouseUnassign,
  type ChannelInventorySettings,
  type ChannelWarehouseList,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, inputClass } from '../../../shared/ui';
import {
  channelInventorySettingsQuery,
  channelWarehousesQuery,
  warehouseChoicesQuery,
} from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Props = { channelId: string; canWrite: boolean };

/** F10 §12.5: the Inventory tab of a channel — warehouse priority and the inventory settings. */
export function ChannelInventoryTab({ channelId, canWrite }: Props) {
  const router = useRouter();
  const { api } = router.options.context;
  const { environmentId } = storeRoute.useRouteContext();
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: assigned } = useSuspenseQuery(
    channelWarehousesQuery(api, environmentId, channelId),
  );
  const { data: settings } = useSuspenseQuery(
    channelInventorySettingsQuery(api, environmentId, channelId),
  );
  const { data: warehouses } = useSuspenseQuery(warehouseChoicesQuery(api, environmentId));
  const writable = canWrite && can(dashboard.permissions, 'channels:write');
  const settingsWritable = canWrite && can(dashboard.permissions, 'inventory:settings');
  return (
    <div className="flex max-w-3xl flex-col gap-8 p-6">
      {writable ? null : <ReadOnlyNotice />}
      <WarehouseOrder
        channelId={channelId}
        assigned={assigned}
        choices={warehouses.items.map((item) => ({ id: item.id, name: item.name }))}
        writable={writable}
      />
      <SettingsForm key={settings.version} settings={settings} writable={settingsWritable} />
    </div>
  );
}

function ReadOnlyNotice() {
  const t = useT();
  return <p className="text-muted-fg text-sm">{t(m.channel.readOnly)}</p>;
}

function WarehouseOrder({
  channelId,
  assigned,
  choices,
  writable,
}: {
  channelId: string;
  assigned: ChannelWarehouseList;
  choices: { id: string; name: string }[];
  writable: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...router.options.context.api, environmentId };
  const [adding, setAdding] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const ids = assigned.items.map((entry) => entry.warehouse.id);
  const free = choices.filter((choice) => !ids.includes(choice.id));

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.channel.failed));
    }
  };
  const move = (index: number, by: number) => {
    const next = [...ids];
    const [item] = next.splice(index, 1);
    if (item === undefined) return;
    next.splice(index + by, 0, item);
    void run(() =>
      callOperation(client, channelWarehouseReorder, {
        channel_id: channelId,
        warehouse_ids: next,
      }),
    );
  };

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t(m.channel.warehouses)}</h3>
      <p className="text-muted-fg text-sm">{t(m.channel.warehousesHelp)}</p>
      {assigned.items.length === 0 ? (
        <p className="text-sm">{t(m.channel.noWarehouses)}</p>
      ) : (
        <ol className="flex flex-col gap-1">
          {assigned.items.map((entry, index) => (
            <li
              key={entry.warehouse.id}
              className="border-border flex items-center gap-2 border-b py-1.5 text-sm"
            >
              <span className="num w-6">{index + 1}</span>
              <span className="flex-1">
                {entry.warehouse.name}
                {entry.warehouse.is_active ? '' : ` · ${t(m.channel.inactive)}`}
              </span>
              {writable ? (
                <>
                  <Button
                    disabled={index === 0}
                    onClick={() => {
                      move(index, -1);
                    }}
                  >
                    {t(m.channel.moveUp)}
                  </Button>
                  <Button
                    disabled={index === ids.length - 1}
                    onClick={() => {
                      move(index, 1);
                    }}
                  >
                    {t(m.channel.moveDown)}
                  </Button>
                  <Button
                    onClick={() => {
                      void run(() =>
                        callOperation(client, channelWarehouseUnassign, {
                          channel_id: channelId,
                          warehouse_ids: [entry.warehouse.id],
                        }),
                      );
                    }}
                  >
                    {t(m.channel.remove)}
                  </Button>
                </>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {writable && free.length > 0 ? (
        <div className="flex gap-2">
          <select
            className={inputClass}
            aria-label={t(m.channel.addWarehouse)}
            value={adding}
            onChange={(event) => {
              setAdding(event.target.value);
            }}
          >
            <option value="" />
            {free.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.name}
              </option>
            ))}
          </select>
          <Button
            disabled={adding === ''}
            onClick={() => {
              void run(async () => {
                await callOperation(client, channelWarehouseAssign, {
                  channel_id: channelId,
                  warehouse_ids: [adding],
                });
                setAdding('');
              });
            }}
          >
            {t(m.channel.addWarehouse)}
          </Button>
        </div>
      ) : null}
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
    </section>
  );
}

type Form = Pick<
  ChannelInventorySettings,
  | 'allocation_strategy'
  | 'allocate_on'
  | 'reservation_enabled'
  | 'reservation_ttl_minutes'
  | 'backorder_policy'
  | 'backorder_limit_default'
  | 'stock_display_mode'
  | 'low_stock_threshold_default'
>;

function SettingsForm({
  settings,
  writable,
}: {
  settings: ChannelInventorySettings;
  writable: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...router.options.context.api, environmentId };
  const [form, setForm] = useState<Form>({
    allocation_strategy: settings.allocation_strategy,
    allocate_on: settings.allocate_on,
    reservation_enabled: settings.reservation_enabled,
    reservation_ttl_minutes: settings.reservation_ttl_minutes,
    backorder_policy: settings.backorder_policy,
    backorder_limit_default: settings.backorder_limit_default,
    stock_display_mode: settings.stock_display_mode,
    low_stock_threshold_default: settings.low_stock_threshold_default,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    setProblem(null);
    try {
      await callOperation(client, channelInventorySettingsUpdate, {
        channel_id: settings.channel_id,
        ...form,
        ...(form.backorder_policy === 'allow_with_limit' ? {} : { backorder_limit_default: null }),
      });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.channel.failed));
    }
  };

  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">{t(m.channel.settings)}</h3>
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.allocationStrategy)}
        <select
          className={inputClass}
          disabled={!writable}
          value={form.allocation_strategy}
          onChange={(event) => {
            set('allocation_strategy', event.target.value as Form['allocation_strategy']);
          }}
        >
          <option value="prioritize_sorting_order">{t(m.channel.strategySorting)}</option>
          <option value="prioritize_high_stock">{t(m.channel.strategyHighStock)}</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.allocateOn)}
        <select
          className={inputClass}
          disabled={!writable}
          value={form.allocate_on}
          onChange={(event) => {
            set('allocate_on', event.target.value as Form['allocate_on']);
          }}
        >
          <option value="order_created">{t(m.channel.allocateOrderCreated)}</option>
          <option value="payment">{t(m.channel.allocatePayment)}</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={form.reservation_enabled}
          disabled={!writable}
          onCheckedChange={(checked) => {
            set('reservation_enabled', checked);
          }}
        />
        {t(m.channel.reservationEnabled)}
      </label>
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.reservationTtl)}
        <input
          className={inputClass}
          type="number"
          min={1}
          max={1440}
          disabled={!writable || !form.reservation_enabled}
          value={form.reservation_ttl_minutes}
          onChange={(event) => {
            set('reservation_ttl_minutes', Number(event.target.value));
          }}
        />
      </label>
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.backorderPolicy)}
        <select
          className={inputClass}
          disabled={!writable}
          value={form.backorder_policy}
          onChange={(event) => {
            set('backorder_policy', event.target.value as Form['backorder_policy']);
          }}
        >
          <option value="disallow">{t(m.channel.backorderDisallow)}</option>
          <option value="allow">{t(m.channel.backorderAllow)}</option>
          <option value="allow_with_limit">{t(m.channel.backorderLimit)}</option>
        </select>
      </label>
      {form.backorder_policy === 'allow_with_limit' ? (
        <label className="flex items-center gap-2 text-sm">
          {t(m.channel.backorderLimitDefault)}
          <input
            className={inputClass}
            type="number"
            min={1}
            disabled={!writable}
            value={form.backorder_limit_default ?? ''}
            onChange={(event) => {
              set(
                'backorder_limit_default',
                event.target.value === '' ? null : Number(event.target.value),
              );
            }}
          />
        </label>
      ) : null}
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.displayMode)}
        <select
          className={inputClass}
          disabled={!writable}
          value={form.stock_display_mode}
          onChange={(event) => {
            set('stock_display_mode', event.target.value as Form['stock_display_mode']);
          }}
        >
          <option value="exact">{t(m.channel.displayExact)}</option>
          <option value="low_stock_hint">{t(m.channel.displayHint)}</option>
          <option value="in_out_only">{t(m.channel.displayInOut)}</option>
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        {t(m.channel.lowThreshold)}
        <input
          className={inputClass}
          type="number"
          min={0}
          disabled={!writable}
          value={form.low_stock_threshold_default}
          onChange={(event) => {
            set('low_stock_threshold_default', Number(event.target.value));
          }}
        />
      </label>
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
      {writable ? (
        <div>
          <Button
            variant="primary"
            onClick={() => {
              void save();
            }}
          >
            {t(m.channel.save)}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
