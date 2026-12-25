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
import { MAP_ENTRIES, changedFields, checkEntries, useDetailForm } from '../../../shared/form';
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
import type { TypeAttributes } from './use-type-attributes';
import { attributeEntries, sendAttributes } from '../lib/attribute-values';
import { attributeIssues, optionIssues } from '../lib/attribute-issues';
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
  attributes: TypeAttributes;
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
  attributes,
}: EditorOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  const toValues = (resource: Product) => toProductValues(resource, units, mode);

  const editor = useDetailForm<ProductValues, Product>({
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
      issues.push(...attributeIssues(attributes.product, values.attributes, '', t));
      if (values.variant) {
        issues.push(
          ...attributeIssues(attributes.variant, values.variant.attributes, 'variant.', t),
        );
        if (mode === 'create') {
          issues.push(
            ...optionIssues(attributes.variant, values.variant.attributes, 'variant.', t),
          );
        }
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
    rowKeys: {
      metadata: 'key',
      private_metadata: 'key',
      channel_listings: 'channel',
      attributes: MAP_ENTRIES,
    },
    onSaved: (saved) => {
      queryClient.setQueryData(productQuery(client, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['product.list'] });
    },
    save: async ({ values, changed, expectedVersion, base: loaded, idempotencyKey }) => {
      if (mode === 'create') {
        const own = attributeEntries(attributes.product, values.attributes, {});
        const first = attributeEntries(attributes.variant, values.variant?.attributes ?? {}, {});
        return sendAttributes(
          [
            { entries: own, from: '', to: '' },
            { entries: first, from: 'variants[0].', to: 'variant.' },
          ],
          () =>
            callOperation(
              { ...client, headers: { ...client.headers, 'Idempotency-Key': idempotencyKey } },
              productCreate,
              {
                ...productPayload(values, null),
                name: values.name,
                product_type: product.product_type.id,
                status: 'draft',
                ...(own.length > 0 ? { attributes: own } : {}),
                ...(values.channel_listings.length > 0
                  ? {
                      channel_listings: productListingPatch(values.channel_listings, [])
                        .add_or_update,
                    }
                  : {}),
                ...(values.variant
                  ? {
                      variants: [
                        {
                          ...createVariantPayload(values.variant, canWriteCost),
                          ...(first.length > 0 ? { attributes: first } : {}),
                        },
                      ],
                    }
                  : {}),
              },
            ),
        );
      }
      const changedSet = new Set(changed);
      const before = toValues(loaded);
      const own = attributeEntries(attributes.product, values.attributes, before.attributes);
      if (changed.some(isProductField) || own.length > 0) {
        await sendAttributes([{ entries: own, from: '', to: '' }], () =>
          callOperation(client, productUpdate, {
            ...productPayload(values, changedSet),
            ...(own.length > 0 ? { attributes: own } : {}),
            id: loaded.id,
            expected_version: expectedVersion,
          }),
        );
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
        const entries = attributeEntries(
          attributes.variant,
          values.variant.attributes,
          before.variant.attributes,
        );
        if (Object.keys(body).length > 0 || entries.length > 0) {
          await sendAttributes([{ entries, from: '', to: 'variant.' }], () =>
            callOperation(client, variantUpdate, {
              ...body,
              ...(entries.length > 0 ? { attributes: entries } : {}),
              id: variant.id,
              expected_version: variant.version,
            }),
          );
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
  return {
    ...editor,
    /**
     * Takes prices the server wrote on its own (a bundle price that follows its items): a cell
     * the server changed shows its value, every other one keeps what the user typed.
     */
    adoptPrices: (latest: Product) => {
      const { form, loaded } = editor;
      const base = toValues(loaded).variant?.prices ?? [];
      const mine = form.getValues().variant?.prices ?? [];
      const theirs = toValues(latest).variant?.prices ?? [];
      editor.adopt(latest);
      if (theirs.length === 0) return;
      form.resetField('variant.prices', { defaultValue: theirs });
      theirs.forEach((row, index) => {
        const before = base.find((item) => item.channel === row.channel);
        const typed = mine.find((item) => item.channel === row.channel);
        if (!before || !typed) return;
        for (const cell of ['price', 'compare_at', 'cost', 'is_available_for_purchase'] as const) {
          if (row[cell] === before[cell] && typed[cell] !== before[cell]) {
            form.setValue(`variant.prices.${index}.${cell}`, typed[cell], { shouldDirty: true });
          }
        }
      });
    },
  };
}
