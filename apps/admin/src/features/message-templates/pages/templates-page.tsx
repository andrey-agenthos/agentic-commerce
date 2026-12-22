import type { Template } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { Button, PageHeader, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { TEMPLATE_TABS, templatesQuery } from '../api/queries';
import { CreateTemplateDialog } from '../components/create-template-dialog';
import { templatesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/templates/');

/** F19 §12.13 Templates list: one tab per channel plus Layouts & snippets. */
export function TemplatesPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const navigate = route.useNavigate();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { tab } = route.useSearch();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(templatesQuery(api, environmentId, tab));
  const writable = can(dashboard.permissions, 'templates:write');
  const [technical] = useTechnicalDetails(api, environmentId);
  // Messages to other apps are a developer's tool: listed with technical details (F19 §12.0.2).
  const tabs = TEMPLATE_TABS.filter((name) => name !== 'webhook' || technical || tab === name);
  const [adding, setAdding] = useState(false);
  const items: Template[] = data.items;

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          writable ? (
            <Button
              variant="primary"
              onClick={() => {
                setAdding(true);
              }}
            >
              {t(m.list.add)}
            </Button>
          ) : null
        }
      >
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = TEMPLATE_TABS.find((name) => name === value) ?? 'email';
            void navigate({ search: { tab: next } });
          }}
        >
          <TabsList>
            {tabs.map((name) => (
              <TabsTrigger key={name} value={name}>
                {t(m.tabs[name])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      <div className="p-6">
        {items.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.list.empty)}</p>
        ) : (
          <table className="border-border bg-panel w-full rounded-lg border text-sm">
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="px-4 py-2 font-medium">{t(m.list.name)}</th>
                <th className="px-4 py-2 font-medium">{t(m.list.category)}</th>
                <th className="px-4 py-2 font-medium">{t(m.list.published)}</th>
                <th className="px-4 py-2 font-medium">{t(m.list.locales)}</th>
                <th className="px-4 py-2 font-medium">{t(m.list.status)}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-border border-t">
                  <td className="px-4 py-2">
                    <Link
                      className="font-medium hover:underline"
                      to="/$orgSlug/$storeSlug/$envSlug/templates/$templateId"
                      params={{ ...params, templateId: item.id }}
                    >
                      {item.name}
                    </Link>
                    {technical ? <div className="num text-muted-fg text-xs">{item.key}</div> : null}
                  </td>
                  <td className="px-4 py-2">
                    {item.kind === 'message' ? t(m.category[item.category]) : t(m.kind[item.kind])}
                  </td>
                  <td className="px-4 py-2">
                    {item.published?.published_at
                      ? format.dateTime(item.published.published_at)
                      : t(m.list.neverPublished)}
                  </td>
                  <td className="num px-4 py-2">
                    {(item.draft ?? item.published)?.locales.join(', ')}
                  </td>
                  <td className="px-4 py-2">
                    <span className="inline-flex flex-wrap gap-1">
                      {item.is_system ? (
                        <StatusBadge tone="info">{t(m.list.system)}</StatusBadge>
                      ) : null}
                      {item.draft ? <StatusBadge tone="warn">{t(m.list.draft)}</StatusBadge> : null}
                      {item.status === 'archived' ? (
                        <StatusBadge tone="neutral">{t(m.list.archived)}</StatusBadge>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {adding ? (
        <CreateTemplateDialog
          client={api}
          environmentId={environmentId}
          tab={tab}
          defaultLocale={dashboard.default_locale}
          technical={technical}
          onClose={() => {
            setAdding(false);
          }}
          onCreated={(id) => {
            void router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/templates/$templateId',
              params: { ...params, templateId: id },
            });
          }}
        />
      ) : null}
    </>
  );
}
