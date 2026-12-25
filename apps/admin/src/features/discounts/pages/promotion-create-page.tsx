import { ApiRequestError, callOperation } from '@commerce/api-client';
import { promotionCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { BundleOfferButton } from '../../merchandising';
import { useT } from '../../../shared/i18n';
import { Button, PageHeader } from '../../../shared/ui';
import { PromotionBuilder } from '../components/promotion-builder';
import { TemplatePicker } from '../components/template-picker';
import {
  TEMPLATES,
  draftFromTemplate,
  draftToPayload,
  emptyDraft,
  type PromotionDraft,
} from '../lib/builder';
import { builderMessages as b } from '../lib/builder-messages';
import { discountsMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/promotions/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** "New promotion": the template picker, then the builder pre-filled from the pick (F13 §12.2). */
export function PromotionCreatePage() {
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
  const template = TEMPLATES.find((item) => item.id === search.template);
  const initial = template
    ? draftFromTemplate(template, channelIds)
    : search.type
      ? emptyDraft(search.type, channelIds)
      : null;

  const openPromotion = (promotionId: string) =>
    router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/promotions/$promotionId',
      params: { ...params, promotionId },
    });
  const create = async (draft: PromotionDraft) => {
    setProblem(null);
    try {
      const created = await callOperation(client, promotionCreate, draftToPayload(draft));
      await openPromotion(created.id);
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.form.failed));
    }
  };

  return (
    <>
      <PageHeader
        title={t(m.createTitle)}
        actions={
          <>
            {/* A bundle can also start from the related products (F11 §12.5). */}
            {initial === null || initial.type === 'bundle' ? (
              <BundleOfferButton
                onCreated={(promotionId) => {
                  void openPromotion(promotionId);
                }}
              />
            ) : null}
            {initial ? (
              <Button
                onClick={() => {
                  void navigate({ search: {} });
                }}
              >
                {t(b.actions.changeTemplate)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg mb-4 text-sm">
            {problem}
          </p>
        ) : null}
        {initial ? (
          <PromotionBuilder
            key={`${search.template ?? ''}:${search.type ?? ''}`}
            mode="create"
            initial={initial}
            channels={dashboard.channels}
            client={client}
            timeZone={dashboard.store_settings.timezone}
            onSubmit={create}
          />
        ) : (
          <TemplatePicker
            onPick={(picked) => {
              void navigate({ search: { template: picked.id } });
            }}
            onScratch={(type) => {
              void navigate({ search: { type } });
            }}
          />
        )}
      </div>
    </>
  );
}
