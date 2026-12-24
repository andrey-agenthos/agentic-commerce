import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  variantGet,
  variantUpdate,
  variantUpdateChannelListings,
  type Variant,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { MAP_ENTRIES, checkEntries, useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { variantQuery } from '../api/queries';
import { editorMessages as m } from '../lib/editor-messages';
import type { TypeAttributes } from './use-type-attributes';
import { attributeEntries, sendAttributes } from '../lib/attribute-values';
import { attributeIssues, optionIssues } from '../lib/attribute-issues';
import { isPrice } from '../lib/money';
import {
  listingPatch,
  variantIssues,
  variantPayload,
  variantToValues,
  type Units,
  type VariantValues,
} from '../lib/variant-form';

type VariantEditorOptions = {
  client: ApiClientOptions;
  environmentId: string;
  variant: Variant;
  units: Units;
  canWriteCost: boolean;
  attributes: TypeAttributes;
};

/** The form of the variant page (§12.6): fields by `variant.update`, prices by the listing operation. */
export function useVariantEditor({
  client,
  environmentId,
  variant,
  units,
  canWriteCost,
  attributes,
}: VariantEditorOptions) {
  const t = useT();
  const queryClient = useQueryClient();
  const toValues = (resource: Variant) => variantToValues(resource, units);
  return useDetailForm<VariantValues, Variant>({
    resource: variant,
    toValues,
    schema: variantUpdate.input,
    toPayload: (values) => ({ ...variantPayload(values, null), id: variant.id }),
    validate: (values) => {
      const issues = [
        ...variantIssues(values, ''),
        ...attributeIssues(attributes.variant, values.attributes, '', t),
        ...optionIssues(attributes.variant, values.attributes, '', t),
      ];
      values.prices.forEach((row, index) => {
        for (const field of ['price', 'compare_at', 'cost'] as const) {
          if (!isPrice(row[field])) {
            issues.push({
              name: `prices.${String(index)}.${field}`,
              message: t(m.pricing.decimals),
            });
          }
        }
      });
      for (const name of ['metadata', 'private_metadata'] as const) {
        checkEntries(values[name]).rows.forEach((problem, index) => {
          if (problem)
            issues.push({ name: `${name}.${String(index)}.key`, message: t(m.errors.metadata) });
        });
      }
      return issues;
    },
    fetchLatest: () => callOperation(client, variantGet, { id: variant.id }),
    rowKeys: {
      metadata: 'key',
      private_metadata: 'key',
      prices: 'channel',
      attributes: MAP_ENTRIES,
    },
    onSaved: (saved) => {
      queryClient.setQueryData(variantQuery(client, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['product.get'] });
    },
    save: async ({ values, changed, expectedVersion, base }) => {
      const before = toValues(base);
      const body = variantPayload(values, new Set(changed));
      const entries = attributeEntries(attributes.variant, values.attributes, before.attributes);
      if (Object.keys(body).length > 0 || entries.length > 0) {
        await sendAttributes([{ entries, from: '', to: '' }], () =>
          callOperation(client, variantUpdate, {
            ...body,
            ...(entries.length > 0 ? { attributes: entries } : {}),
            id: base.id,
            expected_version: expectedVersion,
          }),
        );
      }
      if (changed.includes('prices')) {
        const prices = listingPatch(values.prices, before.prices, canWriteCost);
        if (prices.length > 0) {
          await callOperation(client, variantUpdateChannelListings, {
            id: base.id,
            add_or_update: prices,
          });
        }
      }
      return callOperation(client, variantGet, { id: base.id });
    },
  });
}
