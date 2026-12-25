import { callOperation, ApiRequestError } from '@commerce/api-client';
import {
  productGet,
  productSetDefaultVariant,
  variantDelete,
  type Product,
  type Variant,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useFormContext } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { Card, DetailForm, DetailLayout, MetadataEditor, type Crumb } from '../../../shared/form';
import { DetailHeader } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, ConfirmDialog, StatusBadge } from '../../../shared/ui';
import { VariantStockCard } from '../../inventory';
import { productQuery, variantQuery } from '../api/queries';
import { AttributeFields, AttributesFallback } from '../components/editor/attributes-card';
import { attributeContext, canReadAttributes } from '../lib/attribute-context';
import { CheckboxField, SelectField, TextField } from '../components/editor/fields';
import { usePriceManaged } from '../../merchandising';
import { PriceTable } from '../components/editor/price-table';
import { VariantMediaCard } from '../components/variants/variant-media-card';
import { useStoreContext } from '../hooks/use-channels';
import { useTypeAttributes } from '../hooks/use-type-attributes';
import { useVariantEditor } from '../hooks/use-variant-editor';
import { editorMessages as m } from '../lib/editor-messages';
import { DIMENSION_UNITS, WEIGHT_UNITS } from '../lib/units';
import { variantMessages as v } from '../lib/variant-messages';
import { useState } from 'react';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const FIELD_LABEL: Record<string, MessageDescriptor> = {
  name: m.variant.name,
  sku: m.variant.sku,
  gtin: m.variant.gtin,
  isbn: m.variant.isbn,
  mpn: m.variant.mpn,
  external_reference: m.variant.externalReference,
  track_inventory: m.variant.trackInventory,
  weight_value: m.variant.weight,
  prices: m.pricing.channelPrices,
  attributes: m.cards.attributes,
  metadata: m.fields.publicMetadata,
  private_metadata: m.fields.privateMetadata,
};

function Navigator({
  product,
  variant,
  base,
  onOpen,
}: {
  product: Product;
  variant: Variant;
  base: string;
  onOpen: (href: string) => void;
}) {
  const t = useT();
  const variants = [...product.variants].sort((a, b) => a.sort_order - b.sort_order);
  return (
    <Card title={t(v.page.navigator)}>
      <ul className="flex flex-col gap-1 text-sm">
        {variants.map((item) => {
          const href = `${base}/products/${product.id}/variants/${item.id}`;
          return (
            <li key={item.id}>
              <a
                href={href}
                aria-current={item.id === variant.id ? 'page' : undefined}
                className={item.id === variant.id ? 'font-semibold' : 'text-accent underline'}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                  event.preventDefault();
                  onOpen(href);
                }}
              >
                {item.display_name}
              </a>
              {item.is_default ? (
                <StatusBadge tone="info">{t(v.page.isDefault)}</StatusBadge>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function Hints({ kind }: { kind: Product['product_type']['kind'] }) {
  const t = useT();
  if (kind === 'gift_card')
    return (
      <p className="bg-info-bg text-info-fg rounded px-3 py-2 text-sm">{t(m.kinds.giftCard)}</p>
    );
  if (kind === 'digital')
    return (
      <p className="bg-info-bg text-info-fg rounded px-3 py-2 text-sm">{t(m.kinds.digital)}</p>
    );
  if (kind === 'service')
    return (
      <p className="bg-info-bg text-info-fg rounded px-3 py-2 text-sm">{t(m.kinds.service)}</p>
    );
  return null;
}

function ShippingCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(v.page.shipping)}
      control={control}
      fields={[
        'weight_value',
        'weight_unit',
        'length',
        'width',
        'height',
        'dimension_unit',
        'is_shipping_required',
      ]}
    >
      <div className="grid grid-cols-2 gap-3">
        <TextField name="weight_value" label={t(m.variant.weight)} inputMode="decimal" />
        <SelectField
          name="weight_unit"
          label={t(m.variant.weightUnit)}
          options={WEIGHT_UNITS.map((unit) => ({ value: unit, label: unit }))}
        />
        <TextField name="length" label={t(m.variant.length)} inputMode="decimal" />
        <TextField name="width" label={t(m.variant.width)} inputMode="decimal" />
        <TextField name="height" label={t(m.variant.height)} inputMode="decimal" />
        <SelectField
          name="dimension_unit"
          label={t(m.variant.dimensionUnit)}
          options={DIMENSION_UNITS.map((unit) => ({ value: unit, label: unit }))}
        />
        <SelectField
          name="is_shipping_required"
          label={t(m.variant.requiresShipping)}
          options={[
            { value: 'inherit', label: t(m.variant.inherit) },
            { value: 'yes', label: t(m.variant.yes) },
            { value: 'no', label: t(m.variant.no) },
          ]}
        />
      </div>
    </Card>
  );
}

/** `/products/$productId/variants/$variantId` (F07 §12.6). */
export function VariantPage({ productId, variantId }: { productId: string; variantId: string }) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(variantQuery(api, environmentId, variantId));
  return <VariantEditor key={data.id} productId={productId} variant={data} />;
}

function VariantEditor({ productId, variant }: { productId: string; variant: Variant }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { orgSlug, storeSlug, envSlug } = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const base = `/${orgSlug}/${storeSlug}/${envSlug}`;
  const store = useStoreContext(client);
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: product } = useSuspenseQuery(productQuery(api, environmentId, productId));
  const priceManaged = usePriceManaged(client, product);
  const canWrite = can(dashboard.permissions, 'products:write');
  const canReadCost = can(dashboard.permissions, 'products:read_cost');
  const [deleting, setDeleting] = useState(false);
  const attributes = useTypeAttributes({
    client: api,
    environmentId,
    typeId: product.product_type.id,
    enabled: canReadAttributes(dashboard.permissions),
  });
  const editor = useVariantEditor({
    client,
    environmentId,
    variant,
    units: { weight: store.weightUnit, dimension: store.dimensionUnit },
    canWriteCost: canReadCost,
    attributes,
  });
  const open = (href: string) => {
    void router.navigate({ href });
  };
  const refresh = async () => {
    queryClient.setQueryData(
      productQuery(api, environmentId, productId).queryKey,
      await callOperation(client, productGet, { id: productId }),
    );
  };
  const makeDefault = useMutation({
    mutationFn: () =>
      callOperation(client, productSetDefaultVariant, { id: productId, variant: variant.id }),
    onSuccess: async (next) => {
      queryClient.setQueryData(productQuery(api, environmentId, productId).queryKey, next);
      await queryClient.invalidateQueries({
        queryKey: variantQuery(api, environmentId, variant.id).queryKey,
      });
    },
  });
  const remove = useMutation({
    mutationFn: () => callOperation(client, variantDelete, { id: variant.id }),
    onSuccess: async () => {
      await refresh();
      open(`${base}/products/${productId}`);
    },
  });
  const listed = store.channels.filter((channel) =>
    product.channel_listings.some((listing) => listing.channel === channel.id),
  );
  const crumbs: Crumb[] = [
    { label: t(m.back), href: `${base}/products` },
    { label: product.name, href: `${base}/products/${productId}` },
    { label: variant.display_name },
  ];
  const isLast = product.variants.length <= 1;
  const failure = [makeDefault, remove].find((mutation) => mutation.isError)?.error;
  return (
    <DetailForm
      detail={editor}
      writePermission="products:write"
      entity={t(v.page.title)}
      labelOf={(field) => FIELD_LABEL[field] ?? m.cards.general}
    >
      <DetailLayout
        header={
          <>
            <DetailHeader
              breadcrumbs={crumbs}
              title={variant.display_name}
              id={variant.id}
              onOpen={open}
              pills={
                <>
                  {variant.is_default ? (
                    <StatusBadge tone="info">{t(v.page.isDefault)}</StatusBadge>
                  ) : null}
                  {variant.preorder.enabled ? (
                    <StatusBadge tone="warn">{t(v.page.preorderBadge)}</StatusBadge>
                  ) : null}
                </>
              }
              actions={
                canWrite ? (
                  <>
                    {variant.is_default ? null : (
                      <Button
                        type="button"
                        disabled={makeDefault.isPending}
                        onClick={() => {
                          makeDefault.mutate();
                        }}
                      >
                        {t(v.page.setDefault)}
                      </Button>
                    )}
                    <Button
                      type="button"
                      disabled={isLast}
                      title={isLast ? t(v.page.lastVariantTip) : undefined}
                      onClick={() => {
                        setDeleting(true);
                      }}
                    >
                      {t(v.page.delete)}
                    </Button>
                  </>
                ) : null
              }
            />
            <Hints kind={product.product_type.kind} />
            {failure ? (
              <p role="alert" className="text-bad-fg text-sm">
                {failure instanceof ApiRequestError ? failure.message : t(v.page.failed)}
              </p>
            ) : null}
          </>
        }
        main={
          <>
            <Card
              title={t(v.page.general)}
              fields={['name', 'sku', 'gtin', 'isbn', 'mpn', 'external_reference']}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField name="name" label={t(m.variant.name)} max={250} />
                <TextField name="sku" label={t(m.variant.sku)} mono max={64} />
                <TextField name="gtin" label={t(m.variant.gtin)} mono inputMode="numeric" />
                <TextField name="isbn" label={t(m.variant.isbn)} mono />
                <TextField name="mpn" label={t(m.variant.mpn)} mono />
                <TextField name="external_reference" label={t(m.variant.externalReference)} mono />
              </div>
            </Card>
            {attributes.status === 'ready' ? (
              <AttributeFields
                name="attributes"
                assignments={attributes.variant}
                groups={attributes.groups}
                context={attributeContext(client, store.timeZone, dashboard.permissions)}
                variantOptions
              />
            ) : (
              <AttributesFallback
                status={attributes.status}
                missing={product.missing_required_count}
              />
            )}
            <Card title={t(v.page.pricing)} fields={['prices']}>
              <PriceTable
                prefix=""
                channels={listed}
                canReadCost={canReadCost}
                listings={variant.channel_listings}
                locale={store.locale}
                managed={priceManaged}
              />
            </Card>
            <Card
              title={t(v.page.inventory)}
              fields={[
                'track_inventory',
                'min_per_order',
                'max_per_order',
                'increment',
                'max_per_customer',
                'preorder_enabled',
              ]}
            >
              <CheckboxField name="track_inventory" label={t(m.variant.trackInventory)} />
              {can(dashboard.permissions, 'inventory:read') ? (
                <VariantStockCard variantId={variant.id} channels={store.channels} />
              ) : null}
              <div className="grid grid-cols-2 gap-3">
                <TextField
                  name="min_per_order"
                  label={t(m.variant.minPerOrder)}
                  inputMode="numeric"
                />
                <TextField
                  name="max_per_order"
                  label={t(m.variant.maxPerOrder)}
                  inputMode="numeric"
                />
                <TextField name="increment" label={t(m.variant.increment)} inputMode="numeric" />
                <TextField
                  name="max_per_customer"
                  label={t(m.variant.maxPerCustomer)}
                  inputMode="numeric"
                />
              </div>
              <CheckboxField name="preorder_enabled" label={t(m.variant.preorder)} />
              <div className="grid grid-cols-2 gap-3">
                <TextField name="preorder_end_at" label={t(m.variant.preorderEnd)} />
                <TextField name="preorder_ships_on" label={t(m.variant.shipsOn)} type="date" />
                <TextField
                  name="preorder_threshold"
                  label={t(m.variant.preorderThreshold)}
                  inputMode="numeric"
                />
              </div>
            </Card>
            <ShippingCard />
            <MetadataCardVariant />
            <VariantMediaCard
              client={client}
              product={product}
              variant={variant}
              onSaved={(saved) => {
                queryClient.setQueryData(
                  variantQuery(api, environmentId, saved.id).queryKey,
                  saved,
                );
                editor.adopt(saved);
              }}
            />
          </>
        }
        rail={
          <>
            <Navigator product={product} variant={variant} base={base} onOpen={open} />
            <Card title={t(v.page.availability)}>
              {variant.channel_listings.length === 0 ? (
                <p className="text-muted-fg text-sm">{t(v.page.noListings)}</p>
              ) : null}
              <ul className="flex flex-col gap-1 text-sm">
                {variant.channel_listings.map((listing) => (
                  <li key={listing.id} className="flex items-center gap-2">
                    {store.channels.find((item) => item.id === listing.channel)?.name ??
                      listing.channel}
                    <StatusBadge tone={listing.purchasable ? 'ok' : 'neutral'}>
                      {listing.purchasable
                        ? t(m.pricing.purchasable)
                        : t(m.pricing.notPurchasable, {
                            reason: listing.unpurchasable_reason
                              ? t(m.pricing.reasons[listing.unpurchasable_reason])
                              : '',
                          })}
                    </StatusBadge>
                  </li>
                ))}
              </ul>
            </Card>
          </>
        }
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(v.grid.deleteTitle, { name: variant.display_name })}
        body={t(v.grid.deleteBody)}
        confirmLabel={t(v.page.delete)}
        destructive
        onConfirm={() => {
          remove.mutate();
        }}
      />
    </DetailForm>
  );
}

function MetadataCardVariant() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(v.page.metadata)}
      control={control}
      fields={['metadata', 'private_metadata']}
      collapsible
    >
      <MetadataEditor control={control} name="metadata" label={m.fields.publicMetadata} />
      <MetadataEditor control={control} name="private_metadata" label={m.fields.privateMetadata} />
    </Card>
  );
}
