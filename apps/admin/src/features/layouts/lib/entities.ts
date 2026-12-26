import { callOperation } from '@commerce/api-client';
import { brandGet, categoryGet, collectionGet, pageGet, productGet } from '@commerce/contracts';
import { useQueries } from '@tanstack/react-query';
import type { Client } from '../api/queries';

export const ENTITY_TYPES = ['product', 'category', 'collection', 'brand', 'page'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];
export type EntityRef = { type: EntityType; id: string };

async function nameOf(client: Client, { type, id }: EntityRef): Promise<string> {
  switch (type) {
    case 'product':
      return (await callOperation(client, productGet, { id })).name;
    case 'category':
      return (await callOperation(client, categoryGet, { id })).name;
    case 'collection':
      return (await callOperation(client, collectionGet, { id })).name;
    case 'brand':
      return (await callOperation(client, brandGet, { id })).name;
    case 'page':
      return (await callOperation(client, pageGet, { id })).title;
  }
}

export const entityNameKey = (client: Client, type: EntityType, id: string) =>
  ['layout-entity', client.environmentId, type, id] as const;

/** Names of the referenced entities by id. One that is gone or may not be read keeps its id. */
export function useEntityNames(client: Client, refs: readonly EntityRef[]): Map<string, string> {
  const unique = [...new Map(refs.map((ref) => [ref.id, ref])).values()];
  return useQueries({
    queries: unique.map((ref) => ({
      queryKey: entityNameKey(client, ref.type, ref.id),
      // The id is what we can show instead, so a refusal is not a failure of the page.
      queryFn: () => nameOf(client, ref).catch(() => ref.id),
      staleTime: 60_000,
    })),
    combine: (results) =>
      new Map(unique.map((ref, index) => [ref.id, results[index]?.data ?? ref.id])),
  });
}
