import { ApiRequestError, callOperation } from '@commerce/api-client';
import { shippingMethodDelete, type ShippingMethod, type ShippingZone } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { DetailForm, DetailHeader, DetailLayout } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, ConfirmDialog, PageHeader, StatusBadge } from '../../../shared/ui';
import { useEnvironment } from '../hooks/use-environment';
import { useMethodEditor } from '../hooks/use-method-editor';
import { methodMessages as mm } from '../lib/method-messages';
import { shippingMessages as m } from '../lib/messages';
import { MethodGeneralCard } from './method-general-card';
import { MethodAppCard } from './method-app-card';
import { MethodListingsCard } from './method-listings-card';
import { MethodLiveRatesCard } from './method-live-rates-card';
import { MethodRestrictionsCard } from './method-restrictions-card';
import { MethodTiersCard } from './method-tiers-card';
import { MethodTranslationsCard } from './method-translations-card';

const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: mm.fields.name,
  internal_name: mm.fields.internalName,
  fulfillment_type: mm.fields.fulfillment,
  rate_type: mm.fields.rateType,
  is_active: mm.fields.active,
  listings: mm.fields.listings,
  tiers: mm.fields.tiers,
  postal_rules: mm.fields.postalRules,
  translations: mm.fields.translations,
  carrier_account_id: mm.fields.liveRates,
  carrier_service_code: mm.fields.liveRates,
  markup_percent: mm.fields.liveRates,
  markup_fixed: mm.fields.liveRates,
  rounding: mm.fields.liveRates,
  on_failure: mm.fields.liveRates,
  cache_ttl_seconds: mm.fields.liveRates,
  timeout_ms: mm.fields.liveRates,
  use_carrier_estimate: mm.fields.liveRates,
  external_app_id: mm.fields.appMethods,
};

type MethodEditorProps = { method: ShippingMethod; zone: ShippingZone };

/** The method page body, create (an unsaved method, version 0) or detail (F17 §12.4). */
export function MethodEditor({ method, zone }: MethodEditorProps) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { can } = useAccess();
  const { client, base } = useEnvironment();
  const creating = method.id === '';
  const zoneHref = `${base}/settings/shipping/zones/${zone.id}`;
  const editor = useMethodEditor({
    method,
    zoneChannelIds: zone.channel_ids,
    onSaved: (saved) => {
      if (creating) void router.navigate({ href: `${zoneHref}/methods/${saved.id}` });
    },
  });
  const [deleting, setDeleting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const open = (href: string) => {
    void router.navigate({ href });
  };

  const remove = async () => {
    setProblem(null);
    try {
      await callOperation(client, shippingMethodDelete, { id: method.id });
      await queryClient.invalidateQueries({ queryKey: ['shipping_zone.get'] });
      await queryClient.invalidateQueries({ queryKey: ['shipping_zone.list'] });
      open(zoneHref);
    } catch (error) {
      setProblem(
        error instanceof ApiRequestError && error.code === 'DEPENDENCY'
          ? t(mm.actions.blocked)
          : t(mm.actions.failed),
      );
    }
  };

  const crumbs = [
    { label: t(m.form.back), href: `${base}/settings/shipping` },
    { label: zone.name, href: zoneHref },
  ];
  const header = creating ? (
    <PageHeader title={t(mm.createTitle)} />
  ) : (
    <>
      <DetailHeader
        breadcrumbs={[...crumbs, { label: method.name }]}
        title={method.name}
        id={method.id}
        externalReference={method.external_reference}
        onOpen={open}
        pills={
          method.is_active ? null : (
            <StatusBadge tone="neutral">{t(m.methods.inactive)}</StatusBadge>
          )
        }
        actions={
          can('shipping:delete') ? (
            <Button
              variant="danger-outline"
              onClick={() => {
                setDeleting(true);
              }}
            >
              {t(mm.actions.delete)}
            </Button>
          ) : null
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
      entity={t(mm.detailTitle)}
      labelOf={(field) => FIELD_LABEL[field] ?? mm.general.title}
    >
      <DetailLayout
        header={header}
        main={
          <>
            <MethodGeneralCard creating={creating} />
            <MethodLiveRatesCard />
            <MethodAppCard />
            <MethodListingsCard />
            <MethodTiersCard />
            <MethodRestrictionsCard
              creating={creating}
              excludedCount={method.excluded_product_count}
            />
            <MethodTranslationsCard />
          </>
        }
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(mm.actions.deleteTitle, { name: method.name })}
        body={t(mm.actions.deleteBody, { name: method.name })}
        confirmLabel={t(mm.actions.confirmDelete)}
        destructive
        onConfirm={() => {
          void remove();
        }}
      />
    </DetailForm>
  );
}
