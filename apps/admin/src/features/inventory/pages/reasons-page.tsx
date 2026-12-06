import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  inventoryAdjustmentReasonCreate,
  inventoryAdjustmentReasonUpdate,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, inputClass } from '../../../shared/ui';
import { reasonsQuery } from '../api/queries';
import { inventoryMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** F10 §12.8: the adjustment reasons of the environment. */
export function ReasonsPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: reasons } = useSuspenseQuery(reasonsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const writable = can(dashboard.permissions, 'inventory:settings');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [direction, setDirection] = useState<'increase' | 'decrease' | 'both'>('both');
  const [requiresNote, setRequiresNote] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.reasons.failed));
    }
  };

  const add = (event: SubmitEvent) => {
    event.preventDefault();
    void run(async () => {
      await callOperation(client, inventoryAdjustmentReasonCreate, {
        code,
        name,
        direction,
        requires_note: requiresNote,
      });
      setCode('');
      setName('');
    });
  };

  const directionLabel = {
    increase: m.reasons.directionIncrease,
    decrease: m.reasons.directionDecrease,
    both: m.reasons.directionBoth,
  } as const;

  return (
    <>
      <PageHeader title={t(m.reasons.title)} />
      <div className="flex max-w-4xl flex-col gap-6 p-6">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.reasons.name)}</th>
              <th className="py-1 font-normal">{t(m.reasons.code)}</th>
              <th className="py-1 font-normal">{t(m.reasons.direction)}</th>
              <th className="py-1 font-normal">{t(m.reasons.requiresNote)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {reasons.items.map((reason) => (
              <tr key={reason.id} className="border-border border-t">
                <td className="py-1.5">
                  {reason.name}
                  {reason.is_system ? ` · ${t(m.reasons.builtIn)}` : ''}
                </td>
                <td className="num py-1.5">{reason.code}</td>
                <td className="py-1.5">{t(directionLabel[reason.direction])}</td>
                <td className="py-1.5">{reason.requires_note ? '•' : ''}</td>
                <td className="py-1.5 text-right">
                  {writable ? (
                    <Button
                      onClick={() => {
                        void run(() =>
                          callOperation(client, inventoryAdjustmentReasonUpdate, {
                            id: reason.id,
                            is_active: !reason.is_active,
                          }),
                        );
                      }}
                    >
                      {t(reason.is_active ? m.reasons.deactivate : m.reasons.activate)}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        {writable ? (
          <form className="flex flex-wrap items-end gap-3" onSubmit={add}>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.reasons.code)}
              <input
                className={inputClass}
                required
                minLength={2}
                value={code}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.reasons.name)}
              <input
                className={inputClass}
                required
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t(m.reasons.direction)}
              <select
                className={inputClass}
                value={direction}
                onChange={(event) => {
                  setDirection(event.target.value as typeof direction);
                }}
              >
                <option value="both">{t(m.reasons.directionBoth)}</option>
                <option value="increase">{t(m.reasons.directionIncrease)}</option>
                <option value="decrease">{t(m.reasons.directionDecrease)}</option>
              </select>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={requiresNote}
                onChange={(event) => {
                  setRequiresNote(event.target.checked);
                }}
              />
              {t(m.reasons.requiresNote)}
            </label>
            <Button type="submit" variant="primary">
              {t(m.reasons.add)}
            </Button>
          </form>
        ) : null}
      </div>
    </>
  );
}
