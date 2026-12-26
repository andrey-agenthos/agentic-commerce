import type { GdprRequest } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, StatusBadge } from '../../../shared/ui';
import { customerDataRequestsQuery, type Client } from '../api/queries';
import { dataRequestMessages as m } from '../lib/messages';
import { REQUEST_STATUS } from '../lib/present';
import { DataRequestDialog } from './data-request-dialog';
import { DataRequestSheet } from './data-request-sheet';

/** §12.3 Privacy: the data requests of a customer, and the buttons that create one. */
export function CustomerPrivacyCard({
  client,
  customer,
  canExport,
  canErase,
}: {
  client: Client;
  customer: { id: string; status: string };
  canExport: boolean;
  canErase: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const requests = useQuery(customerDataRequestsQuery(client, customer.id)).data?.items ?? [];
  const [creating, setCreating] = useState<GdprRequest['type'] | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const hasData = customer.status !== 'erased' && customer.status !== 'merged';
  return (
    <section className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{t(m.card.title)}</h2>
      {requests.length === 0 ? (
        <p className="text-muted-fg">{t(m.card.none)}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {requests.map((request) => (
            <li key={request.id} className="flex items-center justify-between gap-2">
              <Button
                variant="ghost"
                className="-ml-2"
                onClick={() => {
                  setOpened(request.id);
                }}
              >
                {t(m.card.entry, {
                  type: t(m.types[request.type]),
                  date: format.date(request.created_at),
                })}
              </Button>
              <StatusBadge tone={REQUEST_STATUS[request.status].tone}>
                {t(REQUEST_STATUS[request.status].label)}
              </StatusBadge>
            </li>
          ))}
        </ul>
      )}
      {hasData && canExport ? (
        <Button
          onClick={() => {
            setCreating('export');
          }}
        >
          {t(m.card.export)}
        </Button>
      ) : null}
      {hasData && canErase ? (
        <Button
          onClick={() => {
            setCreating('erasure');
          }}
        >
          {t(m.card.erase)}
        </Button>
      ) : null}
      {creating === null ? null : (
        <DataRequestDialog
          client={client}
          types={[creating]}
          customerId={customer.id}
          onClose={() => {
            setCreating(null);
          }}
          onCreated={(request) => {
            setCreating(null);
            setOpened(request.id);
          }}
        />
      )}
      {opened === null ? null : (
        <DataRequestSheet
          client={client}
          id={opened}
          canExport={canExport}
          canErase={canErase}
          onClose={() => {
            setOpened(null);
          }}
        />
      )}
    </section>
  );
}
