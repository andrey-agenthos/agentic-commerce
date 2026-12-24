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
import { DataTable, DataTableBar, DataTablePage } from '../../../shared/list';
import { Button, Checkbox, Dialog, Input, PageHeader, Select } from '../../../shared/ui';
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
  const [adding, setAdding] = useState(false);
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
      setAdding(false);
    });
  };

  const directionLabel = {
    increase: m.reasons.directionIncrease,
    decrease: m.reasons.directionDecrease,
    both: m.reasons.directionBoth,
  } as const;

  return (
    <DataTablePage>
      <PageHeader
        title={t(m.reasons.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              onClick={() => {
                setProblem(null);
                setAdding(true);
              }}
            >
              {t(m.reasons.add)}
            </Button>
          ) : null
        }
      />
      <DataTableBar>
        <p>{t(m.reasons.listHelp)}</p>
      </DataTableBar>
      {problem !== null && !adding ? (
        <DataTableBar>
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        </DataTableBar>
      ) : null}
      <DataTable label={t(m.reasons.title)} count={reasons.items.length}>
        <thead>
          <tr>
            <th>{t(m.reasons.name)}</th>
            <th>{t(m.reasons.code)}</th>
            <th>{t(m.reasons.direction)}</th>
            <th>{t(m.reasons.requiresNote)}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {reasons.items.map((reason) => (
            <tr key={reason.id}>
              <td>
                {reason.name}
                {reason.is_system ? ` · ${t(m.reasons.builtIn)}` : ''}
              </td>
              <td className="num">{reason.code}</td>
              <td>{t(directionLabel[reason.direction])}</td>
              <td>{reason.requires_note ? t(m.reasons.yes) : ''}</td>
              <td className="text-right">
                {writable ? (
                  <Button
                    variant="ghost"
                    size="sm"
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
      </DataTable>
      <Dialog
        open={adding}
        onOpenChange={setAdding}
        title={t(m.reasons.add)}
        footer={
          <Button type="submit" form="reason-form" variant="primary">
            {t(m.reasons.add)}
          </Button>
        }
      >
        <form id="reason-form" className="flex flex-col gap-4" onSubmit={add}>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reasons.code)}
            <Input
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
            <Input
              required
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t(m.reasons.direction)}
            <Select
              value={direction}
              onValueChange={(value) => {
                setDirection(value as typeof direction);
              }}
              options={[
                { value: 'both', label: t(m.reasons.directionBoth) },
                { value: 'increase', label: t(m.reasons.directionIncrease) },
                { value: 'decrease', label: t(m.reasons.directionDecrease) },
              ]}
            />
          </label>
          <label className="flex h-8 items-center gap-2 text-sm">
            <Checkbox checked={requiresNote} onCheckedChange={setRequiresNote} />
            {t(m.reasons.requiresNote)}
          </label>
          {problem === null ? null : (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          )}
        </form>
      </Dialog>
    </DataTablePage>
  );
}
