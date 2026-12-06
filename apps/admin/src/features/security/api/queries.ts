import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  memberGet,
  memberList,
  organizationCancelOwnershipTransfer,
  organizationGetOwnershipTransfer,
  organizationPreviewSecurityPolicy,
  organizationTransferOwnership,
  organizationUpdateSecurityPolicy,
} from '@commerce/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { PolicyPayload } from '../lib/policy';

export function ownershipTransferQuery(client: ApiClientOptions, organizationId: string) {
  return queryOptions(
    operationQueryOptions(client, organizationGetOwnershipTransfer, { id: organizationId }),
  );
}

export function transferTargetsQuery(client: ApiClientOptions) {
  return queryOptions(operationQueryOptions(client, memberList, { first: 100, status: 'active' }));
}

export function transferTargetQuery(client: ApiClientOptions, id: string) {
  return queryOptions(operationQueryOptions(client, memberGet, { id }));
}

export function invalidateOrganization(queryClient: QueryClient) {
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const name = query.queryKey[0];
      return typeof name === 'string' && name.startsWith('organization.');
    },
  });
}

export function previewPolicy(client: ApiClientOptions, id: string, payload: PolicyPayload) {
  return callOperation(client, organizationPreviewSecurityPolicy, { id, ...payload });
}

export function savePolicy(
  client: ApiClientOptions,
  id: string,
  payload: PolicyPayload,
  version: number,
) {
  return callOperation(client, organizationUpdateSecurityPolicy, {
    id,
    ...payload,
    expected_version: version,
  });
}

export function startTransfer(
  client: ApiClientOptions,
  input: { id: string; targetMemberId: string; demoteTo: string | undefined },
) {
  return callOperation(client, organizationTransferOwnership, {
    id: input.id,
    target_member_id: input.targetMemberId,
    ...(input.demoteTo ? { demote_self_to_role_id: input.demoteTo } : {}),
  });
}

export function cancelTransfer(client: ApiClientOptions, id: string) {
  return callOperation(client, organizationCancelOwnershipTransfer, { id });
}
