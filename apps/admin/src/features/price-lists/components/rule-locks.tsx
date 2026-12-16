import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { channelPriceLockRemove, channelPriceLockSet } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Textarea } from '../../../shared/ui';
import { channelPriceLocksQuery } from '../api/queries';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  /** The rule's target channel: locks belong to it. */
  channelId: string;
  readOnly: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
};

const cell = 'border-border border-b px-2 py-1.5 text-left';

/** The Locks sub-tab (F12 §12.10): variants the rules leave alone, bulk unlock, lock by id. */
export function RuleLocks({ client, environmentId, channelId, readOnly, run }: Props) {
  const t = useT();
  const format = useFormat();
  const { data } = useQuery(channelPriceLocksQuery(client, environmentId, channelId));
  const locks = data?.items ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  const [locking, setLocking] = useState(false);
  const [ids, setIds] = useState('');
  const scoped = { ...client, environmentId };

  const toggle = (id: string, on: boolean) => {
    setSelected(on ? [...selected, id] : selected.filter((item) => item !== id));
  };

  return (
    <div className="flex flex-col gap-3">
      {readOnly ? null : (
        <div className="flex gap-2">
          <Button
            disabled={selected.length === 0}
            onClick={() => {
              void run(async () => {
                await callOperation(scoped, channelPriceLockRemove, {
                  channel_id: channelId,
                  variant_ids: selected,
                });
                setSelected([]);
              });
            }}
          >
            {t(m.locks.unlock)}
          </Button>
          <Button
            onClick={() => {
              setLocking(true);
            }}
          >
            {t(m.locks.lock)}
          </Button>
        </div>
      )}
      {locks.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.locks.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead className="text-muted-fg text-xs">
            <tr>
              <th className={cell} />
              <th className={cell}>{t(m.locks.sku)}</th>
              <th className={cell}>{t(m.locks.product)}</th>
              <th className={cell}>{t(m.locks.reason)}</th>
              <th className={cell}>{t(m.locks.lockedAt)}</th>
              <th className={cell}>{t(m.locks.note)}</th>
            </tr>
          </thead>
          <tbody>
            {locks.map((lock) => (
              <tr key={lock.variant_id}>
                <td className={cell}>
                  {readOnly ? null : (
                    <Checkbox
                      aria-label={t(m.locks.select, { sku: lock.sku ?? lock.variant_id })}
                      checked={selected.includes(lock.variant_id)}
                      onCheckedChange={(checked) => {
                        toggle(lock.variant_id, checked);
                      }}
                    />
                  )}
                </td>
                <td className={`${cell} num`}>{lock.sku ?? lock.variant_id}</td>
                <td className={cell}>{lock.product_name}</td>
                <td className={cell}>{t(m.locks.reasons[lock.reason])}</td>
                <td className={`${cell} num`}>{format.dateTime(lock.locked_at)}</td>
                <td className={cell}>{lock.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={locking}
        onOpenChange={setLocking}
        title={t(m.locks.lock)}
        footer={
          <Button
            variant="primary"
            disabled={ids.trim() === ''}
            onClick={() => {
              setLocking(false);
              void run(async () => {
                await callOperation(scoped, channelPriceLockSet, {
                  channel_id: channelId,
                  variant_ids: ids
                    .split(/\s+/)
                    .map((id) => id.trim())
                    .filter((id) => id !== ''),
                  reason: 'explicit',
                });
                setIds('');
              });
            }}
          >
            {t(m.locks.lock)}
          </Button>
        }
      >
        <div className="flex flex-col gap-1">
          <label htmlFor="lock-ids" className="text-sm font-medium">
            {t(m.locks.lockIds)}
          </label>
          <Textarea
            id="lock-ids"
            className="num"
            value={ids}
            onChange={(event) => {
              setIds(event.target.value);
            }}
          />
        </div>
      </Dialog>
    </div>
  );
}
