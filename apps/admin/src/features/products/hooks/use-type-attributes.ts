import type { ApiClientOptions } from '@commerce/api-client';
import type { ProductType } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  attributeGroupsQuery,
  attributesBySlugQuery,
  type RendererAssignment,
  type RendererGroup,
} from '../../attributes';
import { productTypeQuery } from '../api/queries';

export type TypeAttributes = {
  /** `unavailable`: no permission to read the type or its attributes, or the read failed. */
  status: 'pending' | 'ready' | 'unavailable';
  product: RendererAssignment[];
  variant: RendererAssignment[];
  groups: readonly (RendererGroup & { name: string })[];
  /** The type itself, once read. */
  type: ProductType | undefined;
};

type Assignment = ProductType['product_attributes'][number] & { is_variant_selection?: boolean };

/** What the product type assigns at both levels, with the full definitions the renderer needs. */
export function useTypeAttributes({
  client,
  environmentId,
  typeId,
  enabled,
}: {
  client: ApiClientOptions;
  environmentId: string;
  typeId: string;
  enabled: boolean;
}): TypeAttributes {
  const type = useQuery({ ...productTypeQuery(client, environmentId, typeId), enabled });
  const levels = {
    product: type.data?.product_attributes ?? [],
    variant: type.data?.variant_attributes ?? [],
  };
  const slugs = [...levels.product, ...levels.variant].map((row) => row.attribute.slug);
  const attributes = useQuery({
    ...attributesBySlugQuery(client, environmentId, slugs),
    enabled: enabled && slugs.length > 0,
  });
  const groups = useQuery({ ...attributeGroupsQuery(client, environmentId), enabled });
  const byId = new Map((attributes.data ?? []).map((attribute) => [attribute.id, attribute]));
  const rows = (assignments: readonly Assignment[]): RendererAssignment[] =>
    assignments.flatMap((row) => {
      const attribute = byId.get(row.attribute.id);
      return attribute
        ? [
            {
              attribute,
              sort_order: row.sort_order,
              group: row.group,
              required: row.effective_required,
              is_variant_selection: row.is_variant_selection === true,
            },
          ]
        : [];
    });
  const failed = !enabled || type.isError || attributes.isError;
  const loading = type.isPending || (slugs.length > 0 && attributes.isPending);
  return {
    status: failed ? 'unavailable' : loading ? 'pending' : 'ready',
    product: rows(levels.product),
    variant: rows(levels.variant),
    groups: groups.data?.items ?? [],
    type: type.data,
  };
}
