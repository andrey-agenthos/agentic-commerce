import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeList, attributeValueList } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';
import { allOf } from '../../../shared/list';

type Client = ApiClientOptions & { environmentId: string };
export type AttributeOption = { slug: string; name: string; hex?: string | undefined };
/** By typed text, or the given slugs (the names of what is selected). */
type Lookup = { search: string } | { slugs: readonly string[] };

const lookupInput = (lookup: Lookup, filter: Record<string, unknown> = {}) => {
  const where = 'slugs' in lookup ? { ...filter, slug: { in: [...lookup.slugs] } } : filter;
  return {
    first: 'slugs' in lookup ? 100 : 30,
    ...(Object.keys(where).length === 0 ? {} : { filter: allOf(where) }),
    ...('search' in lookup && lookup.search !== '' ? { search: lookup.search } : {}),
  };
};
const enabledFor = (lookup: Lookup) => !('slugs' in lookup) || lookup.slugs.length > 0;

/** Attributes for the rule pickers (§12.4 step 4). */
export function attributeOptionsQuery(
  client: Client,
  { numeric = false, ...lookup }: Lookup & { numeric?: boolean },
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [attributeList.name, client.environmentId, 'rule-options', numeric, lookup] as const,
    queryFn: async ({ signal }): Promise<AttributeOption[]> => {
      const page = await callOperation(
        client,
        attributeList,
        lookupInput(lookup, numeric ? { input_type: { eq: 'numeric' } } : {}),
        { signal },
      );
      return page.items.map(({ slug, name }) => ({ slug, name }));
    },
    enabled: enabledFor(lookup),
    staleTime: 30_000,
  });
}

/** Values of one attribute, by slug: the engine compares value slugs. */
export function attributeValueOptionsQuery(client: Client, attribute: string, lookup: Lookup) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [
      attributeValueList.name,
      client.environmentId,
      'rule-options',
      attribute,
      lookup,
    ] as const,
    queryFn: async ({ signal }): Promise<AttributeOption[]> => {
      const page = await callOperation(
        client,
        attributeValueList,
        {
          attribute: attribute.startsWith('atr_') ? attribute : `slug:${attribute}`,
          ...lookupInput(lookup),
        },
        { signal },
      );
      return page.items.flatMap(({ slug, name, swatch }) =>
        slug === null ? [] : [{ slug, name, hex: swatch?.hex ?? undefined }],
      );
    },
    enabled: attribute !== '' && enabledFor(lookup),
    // A typed attribute that does not exist answers 404: the typed value still counts.
    retry: false,
    staleTime: 30_000,
  });
}
