import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { exemptionsQuery, type Client } from '../api/queries';
import { exemptionMessages as m } from '../lib/exemption-messages';
import { ExemptionStatus } from './exemption-cells';
import { ExemptionDialog } from './exemption-dialog';
import { ExemptionSheet } from './exemption-sheet';

/** F14 §12.3 Tax exemptions: those of one customer, with the same details and form as in Taxes. */
export function CustomerExemptionsCard({
  client,
  customer,
  canExempt,
}: {
  client: Client;
  customer: { id: string; name: string };
  canExempt: boolean;
}) {
  const t = useT();
  const query = useQuery(exemptionsQuery(client, { customer_id: customer.id }));
  const rows = query.data?.items ?? [];
  const [opened, setOpened] = useState<string | null>(null);
  const [form, setForm] = useState<'new' | 'edit' | null>(null);
  const current = rows.find((row) => row.id === opened);
  return (
    <section className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{t(m.title)}</h2>
      {rows.length === 0 ? (
        query.isSuccess ? (
          <p className="text-muted-fg">{t(m.card.none)}</p>
        ) : null
      ) : (
        <ul className="flex flex-col gap-1">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                className="-ml-2"
                onClick={() => {
                  setOpened(row.id);
                }}
              >
                {t(m.reasons[row.reason])}
              </Button>
              <ExemptionStatus exemption={row} />
            </li>
          ))}
        </ul>
      )}
      {canExempt ? (
        <Button
          onClick={() => {
            setForm('new');
          }}
        >
          {t(m.add)}
        </Button>
      ) : null}
      {opened === null ? null : (
        <ExemptionSheet
          key={opened}
          client={client}
          id={opened}
          name={customer.name}
          canExempt={canExempt}
          onEdit={() => {
            setForm('edit');
          }}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
      {form === 'new' || (form === 'edit' && current) ? (
        <ExemptionDialog
          client={client}
          exemption={form === 'new' ? null : (current ?? null)}
          customer={{ id: customer.id, label: customer.name }}
          onClose={() => {
            setForm(null);
          }}
          onSaved={() => {
            setForm(null);
          }}
        />
      ) : null}
    </section>
  );
}
