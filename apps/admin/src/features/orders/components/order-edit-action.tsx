import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { orderEditBegin, type Order } from '@commerce/contracts';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { editMessages as m } from '../lib/edit-messages';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
};

/** §12.7 "Edit order": opens an edit (or the one already open) and goes to the edit mode. */
export function EditOrderAction({ client, order }: Props) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const begin = async () => {
    setBusy(true);
    setProblem(null);
    let editId: string | null = null;
    try {
      editId = (await callOperation(client, orderEditBegin, { id: order.id })).id;
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      const open = first?.code === 'EDIT_SESSION_EXISTS' ? first.details?.edit_id : undefined;
      if (typeof open === 'string') editId = open;
      else setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(false);
    }
    if (editId === null) return;
    const base = router.state.location.pathname.replace(/\/orders\/[^/]+$/, '');
    void router.navigate({ href: `${base}/order-edits/${editId}` });
  };

  return (
    <>
      <Button
        disabled={busy}
        onClick={() => {
          void begin();
        }}
      >
        {t(m.action)}
      </Button>
      {problem ? (
        <span role="alert" className="text-bad-fg self-center text-sm">
          {problem}
        </span>
      ) : null}
    </>
  );
}
