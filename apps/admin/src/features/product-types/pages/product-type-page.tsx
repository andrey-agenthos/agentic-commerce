import { callOperation } from '@commerce/api-client';
import { productTypeGet, productTypeUpdate, type ProductType } from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { Ellipsis } from 'lucide-react';
import { useState } from 'react';
import { attributeGroupsQuery } from '../../attributes';
import { can, dashboardContextQuery } from '../../dashboard';
import { DetailForm, DetailLayout, useDetailForm } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, PageHeader, Popover, StatusBadge } from '../../../shared/ui';
import { productTypeQuery, taxClassesQuery } from '../api/queries';
import { GeneralCard } from '../components/general-card';
import { PreviewCard, ProductsCard } from '../components/rail-cards';
import { TypeAssignments } from '../components/type-assignments';
import { DeleteTypeDialog, DuplicateDialog } from '../components/type-dialogs';
import { productsHref } from '../components/type-cells';
import { useTypeActions } from '../hooks/use-type-actions';
import { productTypesMessages as m } from '../lib/messages';
import { checkTemplate, toValues, updatePayload, type TypeValues } from '../lib/type-form';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/product-types/$productTypeId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: m.fields.name,
  slug: m.fields.slug,
  description: m.fields.description,
  kind: m.fields.kind,
  has_variants: m.fields.hasVariants,
  is_shipping_required: m.fields.shipping,
  tax_class_id: m.fields.taxClass,
  default_weight_grams: m.fields.weight,
  track_inventory_default: m.fields.trackInventory,
  variant_name_template: m.fields.variantNameTemplate,
  sku_template: m.fields.skuTemplate,
  external_reference: m.fields.externalReference,
};

type OpenDialog = 'delete' | 'duplicate' | null;

function TypeEditor({ initial }: { initial: ProductType }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: groupList } = useSuspenseQuery(attributeGroupsQuery(api, environmentId));
  const live = useQuery({
    ...productTypeQuery(api, environmentId, initial.id),
    initialData: initial,
  });
  const type = live.data;
  const permissions = dashboard.permissions;
  const canWrite = can(permissions, 'product_types:write');
  const canDelete = can(permissions, 'product_types:delete');
  const canReadProducts = can(permissions, 'products:read');
  const taxes = useQuery({
    ...taxClassesQuery(api, environmentId),
    enabled: can(permissions, 'taxes:read'),
  });
  const slugs = [...type.product_attributes, ...type.variant_attributes].map(
    (entry) => entry.attribute.slug,
  );
  const units = {
    weight: dashboard.store_settings.weight_unit,
    dimension: dashboard.store_settings.dimension_unit,
  };
  const base = `/${params.orgSlug}/${params.storeSlug}/${params.envSlug}`;
  const [dialog, setDialog] = useState<OpenDialog>(null);

  const options = type.variant_attributes.filter((entry) => entry.is_variant_selection);
  const allSlugs = slugs;
  const detail = useDetailForm<TypeValues, ProductType>({
    resource: initial,
    toValues: (resource) => toValues(resource, units),
    schema: productTypeUpdate.input,
    toPayload: (values) => ({ ...updatePayload(values, units), id: initial.id }),
    validate: (values) => {
      const issues: { name: string; message: string }[] = [];
      if (values.name.trim() === '')
        issues.push({ name: 'name', message: t(m.errors.nameRequired) });
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.slug.trim())) {
        issues.push({ name: 'slug', message: t(m.errors.slugFormat) });
      }
      const optionSlugs = options.map((entry) => entry.attribute.slug);
      for (const [field, sku] of [
        ['variant_name_template', false],
        ['sku_template', true],
      ] as const) {
        const problem = checkTemplate(values[field], optionSlugs, allSlugs, sku);
        if (problem) {
          issues.push({
            name: field,
            message:
              problem.kind === 'unknown_token'
                ? t(m.hints.unknownToken, { token: problem.token })
                : t(m.hints.notOption, { slug: problem.slug }),
          });
        }
      }
      return issues;
    },
    fetchLatest: () => callOperation(client, productTypeGet, { id: initial.id }),
    onSaved: (saved) => {
      queryClient.setQueryData(productTypeQuery(api, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['product_type.list'] });
    },
    save: ({ values, expectedVersion }) =>
      callOperation(client, productTypeUpdate, {
        ...updatePayload(values, units),
        id: initial.id,
        expected_version: expectedVersion,
      }),
  });
  const actions = useTypeActions({
    client: api,
    environmentId,
    typeId: initial.id,
    onType: detail.adopt,
  });

  const dialogBase = {
    type,
    client,
    run: actions.run,
    busy: actions.busy,
    onOpenChange: (open: boolean) => {
      if (!open) setDialog(null);
    },
  };
  const open = (href: string) => {
    void router.navigate({ href });
  };
  const typeProducts = productsHref(base, type.id);

  return (
    <>
      <PageHeader
        title={type.name}
        actions={
          <div className="flex items-center gap-2">
            {canReadProducts ? (
              <Button
                onClick={() => {
                  open(typeProducts);
                }}
              >
                {t(m.header.viewProducts)}
              </Button>
            ) : null}
            {canWrite || canDelete ? (
              <Popover
                align="end"
                trigger={
                  <Button size="icon" aria-label={t(m.header.more)}>
                    <Ellipsis aria-hidden="true" className="size-4" />
                  </Button>
                }
              >
                <div className="flex flex-col gap-1">
                  {canWrite ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setDialog('duplicate');
                      }}
                    >
                      {t(m.header.duplicate)}
                    </Button>
                  ) : null}
                  {canDelete ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setDialog('delete');
                      }}
                    >
                      {t(m.header.delete)}
                    </Button>
                  ) : null}
                </div>
              </Popover>
            ) : null}
          </div>
        }
      />
      <DetailForm
        detail={detail}
        writePermission="product_types:write"
        entity={t(m.entity)}
        labelOf={(field) => FIELD_LABEL[field] ?? m.cards.general}
      >
        <DetailLayout
          header={
            <div className="flex items-center gap-2">
              <StatusBadge tone="neutral">{t(m.kinds[type.kind])}</StatusBadge>
              <StatusBadge tone="neutral">
                {t(m.header.products, { count: type.product_count })}
              </StatusBadge>
            </div>
          }
          main={
            <>
              <GeneralCard
                type={type}
                taxClasses={taxes.data?.items ?? []}
                units={units}
                samples={Object.fromEntries(
                  options.map((entry) => [entry.attribute.slug, entry.attribute.name]),
                )}
              />
              <TypeAssignments
                type={type}
                client={client}
                groups={groupList.items}
                timeZone={dashboard.store_settings.timezone}
                permissions={permissions}
                levels={['product', 'variant']}
                onType={detail.adopt}
              />
            </>
          }
          rail={
            <>
              <ProductsCard
                type={type}
                client={api}
                environmentId={environmentId}
                base={base}
                productsHref={typeProducts}
                canReadProducts={canReadProducts}
                onOpen={open}
              />
              <PreviewCard type={type} />
            </>
          }
        />
      </DetailForm>
      {dialog === 'delete' ? (
        <DeleteTypeDialog
          {...dialogBase}
          open
          onDeleted={() => {
            void router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/product-types',
              params,
              search: {},
            });
          }}
        />
      ) : null}
      {dialog === 'duplicate' ? (
        <DuplicateDialog
          {...dialogBase}
          open
          onDuplicated={(id) => {
            void router.navigate({
              to: '/$orgSlug/$storeSlug/$envSlug/product-types/$productTypeId',
              params: { ...params, productTypeId: id },
            });
          }}
        />
      ) : null}
    </>
  );
}

/** `/product-types/$productTypeId` (F06 §12.6). */
export function ProductTypePage() {
  const router = useRouter();
  const { productTypeId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(productTypeQuery(api, environmentId, productTypeId));
  // Another type starts a new form (the hook keeps the first resource it saw).
  return <TypeEditor key={data.id} initial={data} />;
}
