import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  integrationConnectionDelete,
  integrationConnectionDisable,
  integrationConnectionEnable,
  integrationConnectionTest,
  type IntegrationConnection,
} from '@commerce/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, useToast } from '../../../shared/ui';
import { CONNECTION_GET_KEY, CONNECTION_LIST_KEY } from '../api/queries';
import { integrationsMessages as m } from '../lib/messages';

type Props = {
  connection: IntegrationConnection;
  client: ApiClientOptions;
  canWrite: boolean;
  canDelete: boolean;
  /** Called after the connection is deleted (the detail page leaves for the list). */
  onDeleted?: () => void;
  /** Shows the failure of an action; the page owns where it appears. */
  onProblem: (message: string | null) => void;
};

/** Test, enable/disable and delete of one connection (F24 §12.3, §12.4). Confirmations are dialogs. */
export function ConnectionActions({
  connection,
  client,
  canWrite,
  canDelete,
  onDeleted,
  onProblem,
}: Props) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<'disable' | 'delete' | null>(null);

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: CONNECTION_LIST_KEY }),
      queryClient.invalidateQueries({ queryKey: CONNECTION_GET_KEY }),
    ]);
  };
  const failure = (error: unknown) => {
    onProblem(error instanceof ApiRequestError ? error.message : t(m.failed));
  };

  const test = useMutation({
    mutationFn: () => callOperation(client, integrationConnectionTest, { id: connection.id }),
    onSuccess: async (result) => {
      onProblem(null);
      toast.show({
        message: result.ok
          ? result.account
            ? t(m.testResult.okAccount, { name: result.account.name, id: result.account.id })
            : t(m.testResult.ok)
          : (result.error?.message ?? t(m.testResult.failed)),
      });
      await refresh();
    },
    onError: failure,
  });
  const toggle = useMutation({
    mutationFn: () =>
      callOperation(
        client,
        connection.status === 'disabled'
          ? integrationConnectionEnable
          : integrationConnectionDisable,
        { id: connection.id },
      ),
    onSuccess: async () => {
      onProblem(null);
      await refresh();
    },
    onError: failure,
  });
  const remove = useMutation({
    mutationFn: () =>
      callOperation(client, integrationConnectionDelete, {
        id: connection.id,
        ...(connection.used_by.length > 0 ? { force: true } : {}),
      }),
    onSuccess: async () => {
      onProblem(null);
      await refresh();
      onDeleted?.();
    },
    onError: failure,
  });

  const modules = connection.used_by.map((ref) => ref.name).join(', ');
  return (
    <>
      {canWrite ? (
        <>
          <Button
            size="sm"
            disabled={test.isPending}
            aria-label={`${t(m.actions.test)} ${connection.name}`}
            onClick={() => {
              test.mutate();
            }}
          >
            {t(m.actions.test)}
          </Button>
          <Button
            size="sm"
            disabled={toggle.isPending}
            aria-label={`${t(connection.status === 'disabled' ? m.actions.enable : m.actions.disable)} ${connection.name}`}
            onClick={() => {
              if (connection.status === 'disabled') toggle.mutate();
              else setConfirming('disable');
            }}
          >
            {t(connection.status === 'disabled' ? m.actions.enable : m.actions.disable)}
          </Button>
        </>
      ) : null}
      {canDelete ? (
        <Button
          size="sm"
          variant="danger-outline"
          aria-label={`${t(m.actions.delete)} ${connection.name}`}
          onClick={() => {
            setConfirming('delete');
          }}
        >
          {t(m.actions.delete)}
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirming === 'disable'}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(m.disable.title, { name: connection.name })}
        body={t(m.disable.body)}
        confirmLabel={t(m.actions.disable)}
        onConfirm={() => {
          toggle.mutate();
        }}
      />
      <ConfirmDialog
        open={confirming === 'delete'}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        destructive
        title={t(m.remove.title, { name: connection.name })}
        body={
          connection.used_by.length > 0 ? t(m.remove.dependency, { modules }) : t(m.remove.body)
        }
        confirmLabel={t(connection.used_by.length > 0 ? m.remove.force : m.actions.delete)}
        onConfirm={() => {
          remove.mutate();
        }}
      />
    </>
  );
}
