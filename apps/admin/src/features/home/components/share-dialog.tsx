import { callOperation } from '@commerce/api-client';
import { dashboardLayoutDeleteShared, dashboardLayoutSaveShared } from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, ErrorPanel, Select, useToast } from '../../../shared/ui';
import { sharedLayoutsQuery, type Client } from '../api/queries';
import type { LayoutWidget } from '../lib/grid';
import { homeMessages as m } from '../lib/messages';

const EVERYONE = 'environment_default';

/** "Save as default" of §12.4, for a role or the whole environment (`dashboard:manage_layouts`). */
export function ShareDialog({
  client,
  widgets,
  onClose,
}: {
  client: Client;
  widgets: readonly Omit<LayoutWidget, 'visible'>[];
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [target, setTarget] = useState(EVERYONE);
  const shared = useQuery(sharedLayoutsQuery(client));
  const current = shared.data?.items.find((item) => (item.role?.id ?? EVERYONE) === target);
  const scope =
    target === EVERYONE
      ? { scope: 'environment_default' as const }
      : { scope: 'role' as const, role_id: target };

  const finish = async (message: string) => {
    toast.show({ message });
    await queryClient.invalidateQueries();
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      callOperation(client, dashboardLayoutSaveShared, {
        ...scope,
        widgets: [...widgets],
        ...(current === undefined ? {} : { expected_version: current.version }),
      }),
    onSuccess: () => finish(t(m.share.saved)),
  });
  const remove = useMutation({
    mutationFn: () => callOperation(client, dashboardLayoutDeleteShared, scope),
    onSuccess: () => finish(t(m.share.removed)),
  });
  const busy = save.isPending || remove.isPending;
  const error = shared.error ?? save.error ?? remove.error;

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t(m.share.title)}
      description={t(m.share.body)}
      footerStart={
        current === undefined ? null : (
          <Button
            variant="danger-outline"
            disabled={busy}
            onClick={() => {
              remove.mutate();
            }}
          >
            {t(m.share.remove)}
          </Button>
        )
      }
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t(m.customize.cancel)}
          </Button>
          <Button
            disabled={busy || shared.data === undefined}
            onClick={() => {
              save.mutate();
            }}
          >
            {t(m.share.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 text-sm">
        <span className="font-medium">{t(m.share.target)}</span>
        <Select
          aria-label={t(m.share.target)}
          value={target}
          onValueChange={setTarget}
          options={[
            { value: EVERYONE, label: t(m.share.everyone) },
            ...(shared.data?.roles ?? []).map((role) => ({
              value: role.id,
              label: t(m.share.role, { name: role.name }),
            })),
          ]}
        />
        {current === undefined ? null : (
          <p className="text-muted-fg">
            {t(m.share.replaces, { when: format.relative(current.updated_at) })}
          </p>
        )}
        {error === null ? null : <ErrorPanel error={error} />}
      </div>
    </Dialog>
  );
}
