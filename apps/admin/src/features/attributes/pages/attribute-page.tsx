import type { Attribute } from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { Card, DetailForm, DetailLayout, MetadataEditor } from '../../../shared/form';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, PageHeader, StatusBadge, Tabs, TabsList, TabsTrigger } from '../../../shared/ui';
import { attributeGroupsQuery, attributeQuery, validateExistingQuery } from '../api/queries';
import {
  BasicsCard,
  DashboardCard,
  EditorCard,
  RequirementsCard,
  StorefrontCard,
  ValidationCard,
} from '../components/attribute-cards';
import {
  ChangeSlugDialog,
  ChangeUnitDialog,
  ConvertDialog,
  DeleteAttributeDialog,
} from '../components/attribute-dialogs';
import { TranslationsTab } from '../components/translations-tab';
import { UsageTab } from '../components/usage-tab';
import { ReviewSheet } from '../components/value-dialogs';
import { ValuesTab } from '../components/values-tab';
import { useAttributeEditor } from '../hooks/use-attribute-editor';
import { hasValuesTab } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/attributes/$attributeId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: m.fields.name,
  slug: m.fields.slug,
  description: m.fields.description,
  group_id: m.fields.group,
  external_reference: m.fields.externalReference,
  help_text: m.fields.helpText,
  placeholder: m.fields.placeholder,
  config: m.cards.validation,
  metadata: m.metadata.public,
  private_metadata: m.metadata.private,
};

type Tab = 'general' | 'values' | 'usage' | 'translations' | 'metadata';
type Dialog = 'delete' | 'slug' | 'unit' | 'convert' | null;

function MetadataPanel() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.detail.tabMetadata)}
      control={control}
      fields={['metadata', 'private_metadata']}
    >
      <MetadataEditor control={control} name="metadata" label={m.metadata.public} />
      <MetadataEditor control={control} name="private_metadata" label={m.metadata.private} />
    </Card>
  );
}

function SummaryRail({ attribute }: { attribute: Attribute }) {
  const t = useT();
  const format = useFormat();
  return (
    <>
      <Card title={t(m.detail.summary)}>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <dt className="text-muted-fg">{t(m.detail.inputType)}</dt>
          <dd>{t(m.types[attribute.input_type])}</dd>
          <dt className="text-muted-fg">{t(m.detail.usedFor)}</dt>
          <dd>{t(m.usedFor[attribute.attribute_type])}</dd>
        </dl>
        <p className="text-muted-fg text-xs">
          {t(m.detail.created, { date: format.date(attribute.created_at) })}
        </p>
        <p className="text-muted-fg text-xs">
          {t(m.detail.updated, { date: format.date(attribute.updated_at) })}
        </p>
        <p className="text-muted-fg num text-xs">
          {t(m.detail.version, { version: attribute.version })}
        </p>
      </Card>
      <Card title={t(m.detail.usageCard)}>
        <p className="text-sm">
          {t(m.detail.usageTypes, { count: attribute.assigned_type_count })}
        </p>
        <p className="text-sm">{t(m.detail.usageOwners, { count: attribute.usage_count })}</p>
      </Card>
    </>
  );
}

function AttributeEditor({ attribute: initial }: { attribute: Attribute }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: groups } = useSuspenseQuery(attributeGroupsQuery(api, environmentId));
  const live = useQuery({
    ...attributeQuery(api, environmentId, initial.id),
    initialData: initial,
  });
  const attribute = live.data;
  const editor = useAttributeEditor({ client, environmentId, attribute: initial });
  const canWrite = can(dashboard.permissions, 'attributes:write');
  const canDelete = can(dashboard.permissions, 'attributes:delete');
  const tab: Tab =
    search.tab === 'values' && !hasValuesTab(attribute.input_type)
      ? 'general'
      : (search.tab ?? 'general');
  const [dialog, setDialog] = useState<Dialog>(null);
  const [review, setReview] = useState(false);
  const check = useQuery({
    ...validateExistingQuery(api, environmentId, attribute.id),
    enabled: attribute.usage_count > 0,
  });
  const invalid = check.data?.invalid_count ?? 0;
  const formTab = tab === 'general' || tab === 'metadata';

  const refresh = () => {
    void queryClient.invalidateQueries();
  };
  const goTo = (next: Tab) => {
    void navigate({
      search: (previous) => ({ ...previous, tab: next === 'general' ? undefined : next }),
    });
  };
  const dialogProps = {
    client,
    attribute,
    onOpenChange: (open: boolean) => {
      if (!open) setDialog(null);
    },
    onChanged: (outcome: { async: boolean }) => {
      if (dialog === 'delete' && !outcome.async) {
        void router.navigate({
          to: '/$orgSlug/$storeSlug/$envSlug/attributes',
          params,
          search: {},
        });
        return;
      }
      refresh();
    },
  };
  const tabs: { value: Tab; label: MessageDescriptor; show: boolean }[] = [
    { value: 'general', label: m.detail.tabGeneral, show: true },
    { value: 'values', label: m.detail.tabValues, show: hasValuesTab(attribute.input_type) },
    { value: 'usage', label: m.detail.tabUsage, show: true },
    { value: 'translations', label: m.detail.tabTranslations, show: true },
    { value: 'metadata', label: m.detail.tabMetadata, show: true },
  ];

  return (
    <>
      <PageHeader
        title={attribute.name}
        actions={
          canWrite || canDelete ? (
            <div className="flex flex-wrap gap-2">
              {canWrite ? (
                <>
                  <Button
                    onClick={() => {
                      setDialog('slug');
                    }}
                  >
                    {t(m.detail.changeSlug)}
                  </Button>
                  {attribute.unit_system === 'none' ? null : (
                    <Button
                      onClick={() => {
                        setDialog('unit');
                      }}
                    >
                      {t(m.detail.changeUnit)}
                    </Button>
                  )}
                  <Button
                    onClick={() => {
                      setDialog('convert');
                    }}
                  >
                    {t(m.detail.convert)}
                  </Button>
                </>
              ) : null}
              {canDelete ? (
                <Button
                  variant="danger"
                  onClick={() => {
                    setDialog('delete');
                  }}
                >
                  {t(m.detail.delete)}
                </Button>
              ) : null}
            </div>
          ) : undefined
        }
      >
        <Tabs
          value={tab}
          onValueChange={(next) => {
            goTo(next as Tab);
          }}
        >
          <TabsList>
            {tabs
              .filter((entry) => entry.show)
              .map((entry) => (
                <TabsTrigger key={entry.value} value={entry.value}>
                  {t(entry.label)}
                </TabsTrigger>
              ))}
          </TabsList>
        </Tabs>
      </PageHeader>
      {invalid > 0 ? (
        <p
          role="status"
          className="bg-warn-bg text-warn-fg mx-6 mt-4 flex items-center gap-3 rounded px-3 py-2 text-sm"
        >
          {t(m.detail.invalidNote, { count: invalid })}
          <Button
            onClick={() => {
              setReview(true);
            }}
          >
            {t(m.detail.review)}
          </Button>
        </p>
      ) : null}
      <div hidden={!formTab}>
        <DetailForm
          detail={editor}
          writePermission="attributes:write"
          entity={t(m.detail.entity)}
          labelOf={(field) => FIELD_LABEL[field] ?? m.cards.basics}
        >
          <DetailLayout
            header={
              <div className="flex items-center gap-2">
                <StatusBadge tone="neutral">{t(m.types[attribute.input_type])}</StatusBadge>
                <StatusBadge tone="neutral">{t(m.usedFor[attribute.attribute_type])}</StatusBadge>
              </div>
            }
            main={
              tab === 'metadata' ? (
                <MetadataPanel />
              ) : (
                <>
                  <BasicsCard
                    attribute={attribute}
                    groups={groups.items.map((entry) => ({ value: entry.id, label: entry.name }))}
                    slugLocked={attribute.assigned_type_count > 0}
                    onChangeSlug={() => {
                      setDialog('slug');
                    }}
                  />
                  <EditorCard />
                  <ValidationCard type={attribute.input_type} />
                  <StorefrontCard type={attribute.input_type} />
                  <DashboardCard />
                  <RequirementsCard type={attribute.input_type} />
                </>
              )
            }
            rail={<SummaryRail attribute={attribute} />}
          />
        </DetailForm>
      </div>
      <div className="p-6">
        {tab === 'values' ? (
          <ValuesTab
            client={client}
            environmentId={environmentId}
            attribute={attribute}
            canWrite={canWrite}
            canDelete={canDelete}
          />
        ) : null}
        {tab === 'usage' ? <UsageTab attribute={attribute} /> : null}
        {tab === 'translations' ? (
          <TranslationsTab
            client={client}
            attribute={attribute}
            canWrite={canWrite}
            locales={dashboard.content_locales.filter(
              (locale) => locale !== dashboard.default_locale,
            )}
          />
        ) : null}
      </div>
      <ReviewSheet
        open={review}
        onOpenChange={setReview}
        result={check.data}
        loading={check.isPending}
      />
      <DeleteAttributeDialog {...dialogProps} open={dialog === 'delete'} />
      <ChangeSlugDialog {...dialogProps} open={dialog === 'slug'} />
      <ChangeUnitDialog {...dialogProps} open={dialog === 'unit'} />
      <ConvertDialog {...dialogProps} open={dialog === 'convert'} />
    </>
  );
}

/** `/attributes/$attributeId` (F06 §12.3). */
export function AttributePage() {
  const router = useRouter();
  const { attributeId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(attributeQuery(api, environmentId, attributeId));
  // Another attribute starts a new form (the hook keeps the first resource it saw).
  return <AttributeEditor key={data.id} attribute={data} />;
}
