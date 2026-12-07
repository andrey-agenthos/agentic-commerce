import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  priceListSetAssignments,
  type AssigneeRef,
  type PriceListDetail,
} from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select } from '../../../shared/ui';
import { priceListMessages as m } from '../lib/messages';

type Props = {
  list: PriceListDetail;
  client: ApiClientOptions;
  readOnly: boolean;
  /** Runs a change and refreshes the list (errors shown by the page). */
  run: (action: () => Promise<unknown>) => Promise<void>;
};

type Kind = 'customer' | 'customer_group';

/** The Assignments tab (F12 §12.9): channel audience, customers and customer groups. */
export function AssignmentsPanel({ list, client, readOnly, run }: Props) {
  const t = useT();
  const [draft, setDraft] = useState<Record<Kind, string>>({ customer: '', customer_group: '' });
  const change = (add: AssigneeRef[], remove: AssigneeRef[]) =>
    run(() => callOperation(client, priceListSetAssignments, { id: list.id, add, remove }));
  const audience = list.assignments.find((row) => row.assignee_type === 'channel_audience');
  const rowsOf = (kind: Kind) => list.assignments.filter((row) => row.assignee_type === kind);
  const idOf = (row: PriceListDetail['assignments'][number]) =>
    row.customer_id ?? row.customer_group_id ?? '';

  const section = (kind: Kind, title: string, label: string) => (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      {rowsOf(kind).length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.assignments.none)}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {rowsOf(kind).map((row) => (
            <li key={row.id} className="flex items-center gap-3 text-sm">
              <span className="num">{idOf(row)}</span>
              {readOnly ? null : (
                <Button
                  onClick={() => {
                    void change([], [{ type: kind, id: idOf(row) }]);
                  }}
                >
                  {t(m.assignments.remove)}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {readOnly ? null : (
        <div className="flex items-end gap-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`assign-${kind}`} className="text-xs font-medium">
              {label}
            </label>
            <Input
              id={`assign-${kind}`}
              className="num w-72"
              value={draft[kind]}
              onChange={(event) => {
                setDraft({ ...draft, [kind]: event.target.value });
              }}
            />
          </div>
          <Button
            disabled={draft[kind].trim() === ''}
            onClick={() => {
              const id = draft[kind].trim();
              setDraft({ ...draft, [kind]: '' });
              void change([{ type: kind, id }], []);
            }}
          >
            {t(m.assignments.add)}
          </Button>
        </div>
      )}
    </section>
  );

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      {list.assignments.length === 0 ? (
        <p role="status" className="text-warn-fg text-sm">
          {t(m.assignments.empty)}
        </p>
      ) : null}
      <section className="flex flex-col gap-2">
        <label htmlFor="assign-audience" className="text-sm font-semibold">
          {t(m.assignments.audience)}
        </label>
        <Select
          id="assign-audience"
          className="w-72"
          disabled={readOnly}
          value={audience?.audience_scope ?? 'off'}
          onValueChange={(value) => {
            const remove: AssigneeRef[] = audience?.audience_scope
              ? [{ type: 'channel_audience', audience_scope: audience.audience_scope }]
              : [];
            const add: AssigneeRef[] =
              value === 'everyone' || value === 'logged_in'
                ? [{ type: 'channel_audience', audience_scope: value }]
                : [];
            void change(add, remove);
          }}
          options={[
            { value: 'off', label: t(m.assignments.audienceOff) },
            { value: 'everyone', label: t(m.assignments.audienceEveryone) },
            { value: 'logged_in', label: t(m.assignments.audienceLoggedIn) },
          ]}
        />
      </section>
      {section('customer', t(m.assignments.customers), t(m.assignments.customerId))}
      {section('customer_group', t(m.assignments.groups), t(m.assignments.groupId))}
    </div>
  );
}
