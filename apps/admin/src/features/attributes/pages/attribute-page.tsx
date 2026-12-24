import { callOperation } from '@commerce/api-client';
import { attributeGet, type Attribute } from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { Card, DetailForm, DetailLayout } from '../../../shared/form';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  PageHeader,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
} from '../../../shared/ui';
import { attributeGroupsQuery, attributeQuery, validateExistingQuery } from '../api/queries';
import { EditorCard, GeneralCard, SearchCard, ValidationCard } from '../components/attribute-cards';
import {
  ChangeSlugDialog,
  ChangeUnitDialog,
  ConvertDialog,
  DeleteAttributeDialog,
} from '../components/attribute-dialogs';
import { MetadataCard } from '../components/metadata-card';
import { PropertiesCard } from '../components/properties-card';
import { TranslationsTab } from '../components/translations-tab';
import { UsageCard, UsageTab } from '../components/usage-card';
import { ReviewSheet } from '../components/value-dialogs';
import { ValuesCard } from '../components/values-card';
import { useAttributeEditor } from '../hooks/use-attribute-editor';
import { hasValues } from '../lib/input-types';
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
  value_required: m.properties.required,
  visible_in_storefront: m.properties.visible,
  filterable_in_storefront: m.properties.filterable,
  badge_in_storefront: m.properties.badge,
  filterable_in_dashboard: m.properties.filterableDashboard,
  available_in_grid: m.properties.grid,
  is_unique: m.properties.unique,
  storefront_search_weight: m.fields.searchWeight,
  value_sort: m.fields.valueSort,
  metadata: m.metadata.public,
  private_metadata: m.metadata.private,
};

type Tab = 'general' | 'usage' | 'translations';
type Dialog = 'delete' | 'slug' | 'unit' | 'convert';

function SummaryCard({ attribute }: { attribute: Attribute }) {
  const t = useT();
  const format = useFormat();
  return (
    <Card title={t(m.detail.summary)}>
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
  );
}

function ActionsMenu({
  attribute,
  canWrite,
  canDelete,
  onOpen,
}: {
  attribute: Attribute;
  canWrite: boolean;
  canDelete: boolean;
  onOpen: (dialog: Dialog) => void;
}) {
  const t = useT();
  const items: { dialog: Dialog; label: MessageDescriptor; show: boolean }[] = [
    { dialog: 'slug', label: m.detail.changeSlug, show: canWrite },
    {
      dialog: 'unit',
      label: m.detail.changeUnit,
      show: canWrite && attribute.unit_system !== 'none',
    },
    { dialog: 'convert', label: m.detail.convert, show: canWrite },
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="icon" aria-label={t(m.detail.menu)}>
          <Ellipsis aria-hidden="true" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items
          .filter((item) => item.show)
          .map((item) => (
            <DropdownMenuItem
              key={item.dialog}
              onSelect={() => {
                onOpen(item.dialog);
              }}
            >
              {t(item.label)}
            </DropdownMenuItem>
          ))}
        {canDelete ? (
          <>
            {canWrite ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              destructive
              onSelect={() => {
                onOpen('delete');
              }}
            >
              {t(m.detail.delete)}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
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
  // `?tab=values` and `?tab=metadata` are older links to what is now on General.
  const tab: Tab = search.tab === 'usage' || search.tab === 'translations' ? search.tab : 'general';
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [review, setReview] = useState(false);
  const check = useQuery({
    ...validateExistingQuery(api, environmentId, attribute.id),
    enabled: attribute.usage_count > 0,
  });
  const invalid = check.data?.invalid_count ?? 0;

  const valuesChanged = async () => {
    const latest = await callOperation(client, attributeGet, { id: attribute.id });
    queryClient.setQueryData(attributeQuery(api, environmentId, attribute.id).queryKey, latest);
    editor.adopt(latest);
  };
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
  const tabs: { value: Tab; label: MessageDescriptor }[] = [
    { value: 'general', label: m.detail.tabGeneral },
    { value: 'usage', label: m.detail.tabUsage },
    { value: 'translations', label: m.detail.tabTranslations },
  ];

  return (
    <>
      <PageHeader
        title={attribute.name}
        actions={
          canWrite || canDelete ? (
            <ActionsMenu
              attribute={attribute}
              canWrite={canWrite}
              canDelete={canDelete}
              onOpen={setDialog}
            />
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
            {tabs.map((entry) => (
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
      <div hidden={tab !== 'general'}>
        <DetailForm
          detail={editor}
          writePermission="attributes:write"
          entity={t(m.detail.entity)}
          labelOf={(field) => FIELD_LABEL[field] ?? m.cards.general}
        >
          <DetailLayout
            header={
              <div className="flex items-center gap-2">
                <StatusBadge tone="neutral">{t(m.types[attribute.input_type])}</StatusBadge>
                <StatusBadge tone="neutral">{t(m.usedFor[attribute.attribute_type])}</StatusBadge>
              </div>
            }
            main={
              <>
                <GeneralCard
                  attribute={attribute}
                  groups={groups.items.map((entry) => ({ value: entry.id, label: entry.name }))}
                />
                {hasValues(attribute.input_type) ? (
                  <ValuesCard
                    client={client}
                    environmentId={environmentId}
                    attribute={attribute}
                    canWrite={canWrite}
                    canDelete={canDelete}
                    onChanged={valuesChanged}
                  />
                ) : null}
                <EditorCard />
                <ValidationCard type={attribute.input_type} />
                <SearchCard type={attribute.input_type} />
                <MetadataCard startOpen={search.tab === 'metadata'} />
              </>
            }
            rail={
              <>
                <PropertiesCard type={attribute.input_type} />
                <UsageCard
                  client={client}
                  environmentId={environmentId}
                  attribute={attribute.id}
                  onMore={() => {
                    goTo('usage');
                  }}
                />
                <SummaryCard attribute={attribute} />
              </>
            }
          />
        </DetailForm>
      </div>
      <div className="p-6" hidden={tab === 'general'}>
        {tab === 'usage' ? (
          <UsageTab client={client} environmentId={environmentId} attribute={attribute.id} />
        ) : null}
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
