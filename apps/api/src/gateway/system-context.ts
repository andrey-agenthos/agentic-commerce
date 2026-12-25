import { newRequestId } from '@commerce/contracts';
import type { OperationContext } from './handlers.js';

export type Tenancy = {
  organizationId: string;
  storeId: string;
  environmentId: string;
  type: string;
};

/** The system as the actor of a job that runs an operation in one environment. */
export function systemOperationContext(tenancy: Tenancy, operation: string): OperationContext {
  return {
    requestId: newRequestId(),
    operation,
    inputHash: '',
    principal: {
      actor: { type: 'system', id: null },
      organizationId: tenancy.organizationId,
      environmentId: tenancy.environmentId,
      environmentAccess: 'all',
      permissions: new Set<string>(),
    },
    scope: {
      kind: 'environment',
      organizationId: tenancy.organizationId,
      environmentId: tenancy.environmentId,
    },
    environment: {
      id: tenancy.environmentId,
      organizationId: tenancy.organizationId,
      storeId: tenancy.storeId,
      kind: tenancy.type,
      status: 'active',
    },
    apiVersion: '',
    request: { ip: null, userAgent: null },
    response: { headers: {} },
  } as unknown as OperationContext;
}
