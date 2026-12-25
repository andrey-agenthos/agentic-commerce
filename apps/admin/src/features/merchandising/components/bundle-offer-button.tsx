import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import type { PickerOption } from '../../../shared/inputs';
import { Button } from '../../../shared/ui';
import { bundleOfferMessages } from '../lib/bundle-offer-messages';
import { BundleOfferWizard } from './bundle-offer-wizard';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/**
 * Opens the bundle offer wizard over the current page (F11 §12.5): for `product`, or with the
 * anchor still to choose. Shows nothing without merchandising:write.
 */
export function BundleOfferButton({
  product,
  onCreated,
}: {
  product?: PickerOption;
  onCreated?: (promotionId: string) => void;
}) {
  const t = useT();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = useRouter().options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [open, setOpen] = useState(false);
  if (!can(dashboard.permissions, 'merchandising:write')) return null;
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >
        {t(bundleOfferMessages.open)}
      </Button>
      {open ? (
        <BundleOfferWizard
          environmentId={environmentId}
          product={product ?? null}
          channels={dashboard.channels}
          timeZone={dashboard.store_settings.timezone}
          canCreate={can(dashboard.permissions, 'discounts:write')}
          onCreated={onCreated}
          onClose={() => {
            setOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
