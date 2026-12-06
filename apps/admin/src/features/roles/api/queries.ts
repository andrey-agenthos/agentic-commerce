import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  permissionList,
  roleCreate,
  roleDelete,
  roleDuplicate,
  roleList,
  roleUpdate,
} from '@commerce/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';

const STALE_MS = 60_000;

export function rolesQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, roleList, { first: 100 }),
    staleTime: STALE_MS,
  });
}

export function permissionCatalogQuery(client: ApiClientOptions) {
  return queryOptions({
    ...operationQueryOptions(client, permissionList, {}),
    staleTime: STALE_MS,
  });
}

/** A role change also changes who may do what: the role list and the members' answers go stale. */
export function invalidateRoles(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const name = query.queryKey[0];
      return typeof name === 'string' && /^(role|member|organization)\./.test(name);
    },
  });
}

export type RoleDraft = {
  name: string;
  description: string;
  codes: string[];
};

export function createRole(client: ApiClientOptions, level: 'org' | 'store', draft: RoleDraft) {
  return callOperation(client, roleCreate, {
    level,
    name: draft.name,
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    permission_codes: draft.codes,
  });
}

export function updateRole(
  client: ApiClientOptions,
  input: { id: string; version: number; draft: RoleDraft },
) {
  return callOperation(client, roleUpdate, {
    id: input.id,
    name: input.draft.name,
    description: input.draft.description.trim() === '' ? null : input.draft.description.trim(),
    permission_codes: input.draft.codes,
    expected_version: input.version,
  });
}

export function duplicateRole(client: ApiClientOptions, id: string, name: string) {
  return callOperation(client, roleDuplicate, { id, name });
}

export function deleteRole(client: ApiClientOptions, id: string, reassignTo: string | undefined) {
  return callOperation(client, roleDelete, {
    id,
    ...(reassignTo ? { reassign_to_role_id: reassignTo } : {}),
  });
}
