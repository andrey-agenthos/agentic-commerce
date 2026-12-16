import { ApiRequestError, callOperation } from '@commerce/api-client';
import { carrierAccountCreate } from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import { shippingConnectionsQuery } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { carrierMessages as m } from '../lib/carrier-messages';

type Props = { open: boolean; onOpenChange: (open: boolean) => void };

/**
 * "Connect carrier" (F17 §12.5): binds an active F24 shipping connection, whose wizard holds the
 * credentials, to a new carrier account. The account is described and validated on create.
 */
export function ConnectCarrierDialog({ open, onOpenChange }: Props) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api, client, environmentId, base } = useEnvironment();
  const { data } = useQuery({ ...shippingConnectionsQuery(api, environmentId), enabled: open });
  const connections = data?.items ?? [];
  const [connection, setConnection] = useState('');
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const created = await callOperation(client, carrierAccountCreate, {
        name: name.trim(),
        integration_connection_id: connection,
      });
      await queryClient.invalidateQueries({ queryKey: ['carrier_account.list'] });
      onOpenChange(false);
      void router.navigate({ href: `${base}/settings/shipping/carriers/${created.id}` });
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.dialog.title)}
      description={t(m.dialog.body)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.dialog.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={busy || connection === '' || name.trim() === ''}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.dialog.submit)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {connections.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.dialog.none)}</p>
        ) : (
          <label className="flex flex-col gap-1 text-sm">
            <span>{t(m.dialog.connection)}</span>
            <Select
              value={connection}
              onValueChange={(value) => {
                setConnection(value);
                const picked = connections.find((item) => item.id === value);
                if (picked && name.trim() === '') setName(picked.name);
              }}
              placeholder={t(m.dialog.choose)}
              aria-label={t(m.dialog.connection)}
              options={connections.map((item) => ({
                value: item.id,
                label: `${item.name} (${item.definition_key})`,
              }))}
            />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.dialog.name)}</span>
          <Input
            value={name}
            maxLength={100}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <div>
          <Button
            onClick={() => {
              void router.navigate({
                href: `${base}/extensions/integrations?tab=catalog&category=shipping`,
              });
            }}
          >
            {t(m.dialog.catalog)}
          </Button>
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
