import { ApiRequestError, callOperation } from '@commerce/api-client';
import { shippingZoneDelete, shippingZoneDuplicate, type ShippingZone } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { DetailForm, DetailHeader, DetailLayout } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Input, PageHeader, StatusBadge } from '../../../shared/ui';
import { useEnvironment } from '../hooks/use-environment';
import { useZoneEditor } from '../hooks/use-zone-editor';
import { shippingMessages as m } from '../lib/messages';
import { blockerTypes } from '../lib/zone-form';
import { CountriesSection, ZoneGeneralCard } from './zone-general-card';
import { ZoneMethodsCard } from './zone-methods-card';
import { ChannelsCard, WarehousesCard, ZoneMetadataCard } from './zone-sidebar';

const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: m.form.name,
  description: m.form.description,
  is_default: m.form.isDefault,
  is_active: m.form.isActive,
  countries: m.form.countries,
  channel_ids: m.form.channels,
  warehouse_ids: m.form.warehouses,
  metadata: m.form.publicMetadata,
  private_metadata: m.form.privateMetadata,
};

/** The zone page body, create (an unsaved zone, version 0) or detail (F17 §12.2). */
export function ZoneEditor({ zone }: { zone: ShippingZone }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAccess();
  const { client, base } = useEnvironment();
  const creating = zone.id === '';
  const listHref = `${base}/settings/shipping`;
  const editor = useZoneEditor({
    zone,
    onSaved: (saved) => {
      if (creating) void router.navigate({ href: `${listHref}/zones/${saved.id}` });
    },
  });
  const [deleting, setDeleting] = useState(false);
  const [duplicating, setDuplicating] = useState(false);
  const [copyName, setCopyName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const open = (href: string) => {
    void router.navigate({ href });
  };

  const fail = (error: unknown) => {
    const blockers = blockerTypes(error);
    setProblem(
      blockers.length > 0
        ? t(m.detail.blocked, { blockers: blockers.join(', ') })
        : error instanceof ApiRequestError
          ? error.message
          : t(m.detail.actionFailed),
    );
  };
  const remove = async () => {
    setProblem(null);
    try {
      await callOperation(client, shippingZoneDelete, { id: zone.id });
      await queryClient.invalidateQueries({ queryKey: ['shipping_zone.list'] });
      open(listHref);
    } catch (error) {
      fail(error);
    }
  };
  const duplicate = async () => {
    setProblem(null);
    try {
      const copy = await callOperation(client, shippingZoneDuplicate, {
        id: zone.id,
        name: copyName.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ['shipping_zone.list'] });
      open(`${listHref}/zones/${copy.id}`);
    } catch (error) {
      setDuplicating(false);
      fail(error);
    }
  };

  const header = creating ? (
    <PageHeader title={t(m.createTitle)} />
  ) : (
    <>
      <DetailHeader
        breadcrumbs={[{ label: t(m.form.back), href: listHref }, { label: zone.name }]}
        title={zone.name}
        id={zone.id}
        externalReference={zone.external_reference}
        onOpen={open}
        pills={
          <>
            {zone.is_default ? <StatusBadge tone="info">{t(m.detail.default)}</StatusBadge> : null}
            {zone.is_active ? null : (
              <StatusBadge tone="neutral">{t(m.detail.inactive)}</StatusBadge>
            )}
          </>
        }
        actions={
          <>
            {can('shipping:write') ? (
              <Button
                onClick={() => {
                  setCopyName(t(m.detail.duplicateDefaultName, { name: zone.name }));
                  setDuplicating(true);
                }}
              >
                {t(m.detail.duplicate)}
              </Button>
            ) : null}
            {can('shipping:delete') ? (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setDeleting(true);
                }}
              >
                {t(m.detail.delete)}
              </Button>
            ) : null}
          </>
        }
      />
      {problem ? (
        <p role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          {problem}
        </p>
      ) : null}
    </>
  );

  return (
    <DetailForm
      detail={editor}
      writePermission="shipping:write"
      mode={creating ? 'create' : 'edit'}
      entity={t(m.detail.title)}
      labelOf={(field) => FIELD_LABEL[field] ?? m.form.general}
    >
      <DetailLayout
        header={header}
        main={
          <>
            <ZoneGeneralCard />
            <CountriesSection />
            {creating ? null : <ZoneMethodsCard methods={zone.methods} />}
          </>
        }
        rail={
          <>
            <ChannelsCard warnings={zone.warnings} />
            <WarehousesCard />
            <ZoneMetadataCard />
          </>
        }
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.detail.deleteTitle, { name: zone.name })}
        body={t(m.detail.deleteBody, { name: zone.name, count: zone.method_count })}
        confirmLabel={t(m.detail.confirmDelete)}
        destructive
        onConfirm={() => {
          void remove();
        }}
      />
      <Dialog
        open={duplicating}
        onOpenChange={setDuplicating}
        title={t(m.detail.duplicateTitle)}
        footer={
          <>
            <Button
              onClick={() => {
                setDuplicating(false);
              }}
            >
              {t(m.detail.cancel)}
            </Button>
            <Button
              variant="primary"
              disabled={copyName.trim() === ''}
              onClick={() => {
                void duplicate();
              }}
            >
              {t(m.detail.duplicateConfirm)}
            </Button>
          </>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.detail.duplicateName)}
          <Input
            value={copyName}
            onChange={(event) => {
              setCopyName(event.target.value);
            }}
          />
        </label>
      </Dialog>
    </DetailForm>
  );
}
