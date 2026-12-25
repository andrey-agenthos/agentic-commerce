import { ApiRequestError, callOperation } from '@commerce/api-client';
import { seoSettingsUpdate } from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { SettingsForm } from '../../../shared/settings';
import {
  ConfirmDialog,
  PageHeader,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { seoSettingsQuery } from '../api/queries';
import {
  SeoGeneralTab,
  SeoRobotsTab,
  SeoSitemapsTab,
  SeoStructuredTab,
  SeoTitlesTab,
  SeoUrlsTab,
} from '../components/seo-tabs';
import { contentMessages } from '../lib/messages';
import {
  SEO_TABS,
  patchOf,
  valuesOf,
  type PATTERN_KINDS,
  type SeoTab,
  type SeoValues,
} from '../lib/seo-form';

const m = contentMessages.seo;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/seo');

/** Settings › SEO (F21 §12.8, a tab per group of settings, one form). */
export function SeoSettingsPage() {
  const t = useT();
  const router = useRouter();
  const navigate = route.useNavigate();
  const { tab } = route.useSearch();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(seoSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'seo:write');
  const slugs = dashboard.channels.map(({ slug }) => slug);
  const [channel, setChannel] = useState<string | null>(null);
  const { show } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmTypes, setConfirmTypes] = useState<string[] | null>(null);
  const { handleSubmit, control, reset, formState } = useForm<SeoValues>({
    defaultValues: valuesOf(settings, slugs),
  });

  const save = async (values: SeoValues, confirm: boolean) => {
    setProblem(null);
    try {
      const saved = await callOperation(client, seoSettingsUpdate, {
        ...patchOf(values, settings),
        ...(confirm ? { confirm_url_change: true } : {}),
      });
      queryClient.setQueryData(seoSettingsQuery(api, environmentId).queryKey, saved);
      reset(valuesOf(saved, slugs));
      show({ message: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'CONFIRMATION_REQUIRED') {
        const changed = (first.details?.['changed_patterns'] as string[] | undefined) ?? [];
        setConfirmTypes(changed);
        return;
      }
      setProblem(
        first?.code === 'CONFLICT'
          ? t(m.conflict)
          : first
            ? `${first.field ? `${first.field}: ` : ''}${first.message}`
            : t(m.failed),
      );
    }
  };
  const fields = { control, client, disabled: !canWrite };
  const perChannel = {
    ...fields,
    channels: dashboard.channels,
    channel,
    onChannelChange: setChannel,
  };
  const submit = handleSubmit((values) => save(values, false));

  return (
    <>
      <PageHeader title={t(m.title)}>
        <Tabs
          value={tab}
          onValueChange={(next) => {
            void navigate({ search: { tab: next as SeoTab } });
          }}
        >
          <TabsList>
            {SEO_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(m.tabs[key])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <SettingsForm
        dirty={formState.isDirty}
        saving={formState.isSubmitting}
        writable={canWrite}
        error={problem}
        onSubmit={() => void submit()}
        onDiscard={() => {
          reset(valuesOf(settings, slugs));
          setProblem(null);
        }}
      >
        <fieldset disabled={!canWrite} className="contents">
          {tab === 'general' ? (
            <SeoGeneralTab {...fields} nonProduction={dashboard.environment.banner !== null} />
          ) : null}
          {tab === 'urls' ? <SeoUrlsTab {...fields} /> : null}
          {tab === 'titles' ? <SeoTitlesTab {...fields} /> : null}
          {tab === 'robots' ? <SeoRobotsTab {...perChannel} /> : null}
          {tab === 'sitemaps' ? <SeoSitemapsTab {...perChannel} /> : null}
          {tab === 'structured' ? <SeoStructuredTab {...fields} /> : null}
        </fieldset>
      </SettingsForm>
      <ConfirmDialog
        open={confirmTypes !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTypes(null);
        }}
        title={t(m.urls.confirmTitle)}
        body={t(m.urls.confirmBody, {
          types: (confirmTypes ?? [])
            .map((kind) => t(m.urls.types[kind as (typeof PATTERN_KINDS)[number]]))
            .join(', '),
        })}
        confirmLabel={t(m.urls.confirm)}
        destructive
        onConfirm={() => {
          setConfirmTypes(null);
          void handleSubmit((values) => save(values, true))();
        }}
      />
    </>
  );
}
