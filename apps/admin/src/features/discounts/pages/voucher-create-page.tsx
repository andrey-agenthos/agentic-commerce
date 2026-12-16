import { ApiRequestError, callOperation } from '@commerce/api-client';
import { voucherCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader } from '../../../shared/ui';
import { VoucherForm } from '../components/voucher-form';
import { PRESETS, presetDraft, voucherCreatePayload, type VoucherDraft } from '../lib/voucher-form';
import { voucherMessages as m } from '../lib/voucher-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/vouchers/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** "New discount code": a preset, then the editor (F13 §12.3 empty state, §12.4). */
export function VoucherCreatePage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [problem, setProblem] = useState<string | null>(null);
  const channelIds = dashboard.channels.map((channel) => channel.id);

  const create = async (draft: VoucherDraft) => {
    setProblem(null);
    try {
      const created = await callOperation(client, voucherCreate, voucherCreatePayload(draft));
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/vouchers/$voucherId',
        params: { ...params, voucherId: created.id },
        search: created.code_mode === 'unique' ? { tab: 'codes' } : {},
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(
        first?.field ? `${first.field}: ${first.message}` : (first?.message ?? t(m.form.failed)),
      );
    }
  };

  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <div className="p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg mb-4 text-sm">
            {problem}
          </p>
        ) : null}
        {search.preset ? (
          <VoucherForm
            key={search.preset}
            mode="create"
            initial={presetDraft(search.preset, channelIds)}
            channels={dashboard.channels}
            client={client}
            timeZone={dashboard.store_settings.timezone}
            onSubmit={create}
          />
        ) : (
          <section aria-label={t(m.presets.title)} className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold">{t(m.presets.title)}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {PRESETS.map((preset) => (
                <Button
                  key={preset}
                  className="h-20 justify-start"
                  onClick={() => {
                    void navigate({ search: { preset } });
                  }}
                >
                  {t(m.presets[preset])}
                </Button>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
