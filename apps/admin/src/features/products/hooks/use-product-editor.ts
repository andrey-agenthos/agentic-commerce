import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  productCreate,
  productGet,
  productUpdate,
  productUpdateChannelListings,
  variantUpdate,
  variantUpdateChannelListings,
  type Product,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { changedFields, checkEntries, useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { productQuery } from '../api/queries';
import { editorMessages as m } from '../lib/editor-messages';
import {
  createVariantPayload,
  defaultVariant,
  isProductField,
  productListingPatch,
  productPayload,
  toProductValues,
  type ProductValues,
} from '../lib/product-form';
import { isPrice } from '../lib/money';
import type { Units } from '../lib/variant-form';
import { listingPatch, variantIssues, variantPayload } from '../lib/variant-form';

type EditorOptions = {
  client: ApiClientOptions;
  environmentId: string;
  product: Product;
  mode: 'edit' | 'create';
  units: Units;
  canWriteCost: boolean;
};

/**
 * The form of the product editor (F07 §12.3): product fields, channel listings and the default
 * variant of a single-variant product, saved by their own operations in the order the contracts
 * need (listings before variant prices), with `expected_version` on the product update.
 */
export function useProductEditor({
  client,
  environmentId,
  product,
  mode,
  units,
  canWriteCost,
}: EditorOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  const toValues = (resource: Product) => toProductValues(resource, units);

  return useDetailForm<ProductValues, Product>({
    resource: product,
    toValues,
    schema: mode === 'create' ? productCreate.input : productUpdate.input,
    toPayload: (values) =>
      mode === 'create'
        ? { ...productPayload(values, null), product_type: product.product_type.id }
        : { ...productPayload(values, null), id: product.id },
    validate: (values) => {
      const issues: { name: string; message: string }[] = [];
      if (values.name.trim() === '')
        issues.push({ name: 'name', message: t(m.errors.nameRequired) });
      checkEntries(values.metadata).rows.forEach((problem, index) => {
        if (problem)
          issues.push({ name: `metadata.${String(index)}.key`, message: t(m.errors.metadata) });
      });
      checkEntries(values.private_metadata).rows.forEach((problem, index) => {
        if (problem) {
          issues.push({
            name: `private_metadata.${String(index)}.key`,
            message: t(m.errors.metadata),
          });
        }
      });
      values.channel_listings.forEach((row, index) => {
        if (
          row.unpublish_at !== '' &&
          row.published_at !== '' &&
          row.unpublish_at <= row.published_at
        ) {
          issues.push({
            name: `channel_listings.${String(index)}.unpublish_at`,
            message: t(m.availability.unpublishBeforePublish),
          });
        }
      });
      if (values.variant) {
        issues.push(...variantIssues(values.variant, 'variant.'));
        values.variant.prices.forEach((row, index) => {
          for (const field of ['price', 'compare_at', 'cost'] as const) {
            if (!isPrice(row[field])) {
              issues.push({
                name: `variant.prices.${String(index)}.${field}`,
                message: t(m.pricing.decimals),
              });
            }
          }
        });
      }
      return issues;
    },
    fetchLatest: () => callOperation(client, productGet, { id: product.id }),
    rowKeys: { metadata: 'key', private_metadata: 'key', channel_listings: 'channel' },
    onSaved: (saved) => {
      queryClient.setQueryData(productQuery(client, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['product.list'] });
    },
    save: async ({ values, changed, expectedVersion, base: loaded, idempotencyKey }) => {
      if (mode === 'create') {
        const created = await callOperation(
          { ...client, headers: { ...client.headers, 'Idempotency-Key': idempotencyKey } },
          productCreate,
          {
            ...productPayload(values, null),
            name: values.name,
            product_type: product.product_type.id,
            status: 'draft',
            ...(values.channel_listings.length > 0
              ? { channel_listings: productListingPatch(values.channel_listings, []).add_or_update }
              : {}),
            ...(values.variant
              ? { variants: [createVariantPayload(values.variant, canWriteCost)] }
              : {}),
          },
        );
        return created;
      }
      const changedSet = new Set(changed);
      const before = toValues(loaded);
      if (changed.some(isProductField)) {
        await callOperation(client, productUpdate, {
          ...productPayload(values, changedSet),
          id: loaded.id,
          expected_version: expectedVersion,
        });
      }
      if (changedSet.has('channel_listings')) {
        const patch = productListingPatch(values.channel_listings, before.channel_listings);
        await callOperation(client, productUpdateChannelListings, {
          id: loaded.id,
          ...(patch.add_or_update.length > 0 ? { add_or_update: patch.add_or_update } : {}),
          ...(patch.remove_channels.length > 0
            ? { remove_channels: patch.remove_channels, remove_variant_listings: true }
            : {}),
        });
      }
      const variant = defaultVariant(loaded);
      if (changedSet.has('variant') && values.variant && before.variant && variant) {
        const variantChanged = new Set(changedFields(before.variant, values.variant));
        const body = variantPayload(values.variant, variantChanged);
        if (Object.keys(body).length > 0) {
          await callOperation(client, variantUpdate, {
            ...body,
            id: variant.id,
            expected_version: variant.version,
          });
        }
        const prices = listingPatch(values.variant.prices, before.variant.prices, canWriteCost);
        if (prices.length > 0) {
          await callOperation(client, variantUpdateChannelListings, {
            id: variant.id,
            add_or_update: prices,
          });
        }
      }
      return callOperation(client, productGet, { id: loaded.id });
    },
  });
}
