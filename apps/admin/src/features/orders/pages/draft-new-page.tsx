import { ApiRequestError, callOperation } from '@commerce/api-client';
import { draftOrderCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader, Select } from '../../../shared/ui';
import { draftMessages as m } from '../lib/draft-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/draft-orders/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** §12.6 a new draft starts with its channel (it sets currency, prices and delivery). */
export function DraftNewPage() {
  const t = useT();
  const router = useRouter();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const channels = context.channels.filter((channel) => channel.status === 'active');
  const [channel, setChannel] = useState(channels[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const create = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const draft = await callOperation({ ...api, environmentId }, draftOrderCreate, {
        channel_id: channel,
        lines: [],
        voucher_codes: [],
        manual_discounts: [],
      });
      void router.navigate({
        href: `/${orgSlug}/${storeSlug}/${envSlug}/draft-orders/${draft.id}`,
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t(m.new.title)} />
      <div className="flex max-w-md flex-col gap-3 p-6">
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.new.channel)}</span>
          <Select
            aria-label={t(m.new.channel)}
            value={channel}
            onValueChange={setChannel}
            options={channels.map((item) => ({
              value: item.id,
              label: `${item.name} (${item.currency})`,
            }))}
          />
        </label>
        <p className="text-muted-fg text-sm">{t(m.new.body)}</p>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <div>
          <Button
            variant="primary"
            disabled={busy || channel === ''}
            onClick={() => {
              void create();
            }}
          >
            {t(m.new.submit)}
          </Button>
        </div>
      </div>
    </>
  );
}
