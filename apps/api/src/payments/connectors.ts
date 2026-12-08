import { ApiError, paymentError, type AdapterError } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import type { TransactionResult } from '../integrations/payment-contract.js';
import {
  ExtensionTimeout,
  type ActionResponse,
  type PaymentsDependencies,
  type SessionResponse,
} from './ports.js';
import type { GatewayRow } from './support.js';

// F16.4 connector gateways (F16 §2.3, F24 §9.6.2): calls of the gateway's integration connection
// through the F24 runtime and the mapping of the connector's `TransactionResult` onto the §9.6
// session and action responses the ledger code already applies.

/** Who reports results: the app for app gateways, the PSP's answer for connectors (F16 §5.6). */
export type Reporter = {
  source: 'app_report' | 'psp_response';
  created_by_type: 'app' | 'system';
  created_by_id: string | null;
};

export function reporterOf(gateway: GatewayRow): Reporter {
  return gateway.kind === 'connector'
    ? { source: 'psp_response', created_by_type: 'system', created_by_id: null }
    : { source: 'app_report', created_by_type: 'app', created_by_id: gateway.app_id };
}

/** A connector call that failed without a result (F24 §9.6.1 error other than a timeout). */
export class ConnectorFailure extends Error {
  constructor(readonly error: AdapterError) {
    super(error.message);
    this.name = 'ConnectorFailure';
  }
}

/** The F16 failure code of a connector error. */
export function failureCodeOfError(error: AdapterError): string {
  switch (error.code) {
    case 'TIMEOUT':
      return 'timeout';
    case 'UNAVAILABLE':
    case 'RATE_LIMITED':
      return 'provider_unavailable';
    case 'VALIDATION':
      return 'invalid_request';
    case 'UNSUPPORTED':
      return 'not_supported';
    default:
      return 'processing_error';
  }
}

/** GATEWAY_ERROR for a connector call that failed (the failure event is already recorded). */
export function connectorFailed(error: AdapterError, transactionId?: string): ApiError {
  return paymentError('GATEWAY_ERROR', undefined, {
    failure_code: failureCodeOfError(error),
    provider_code: error.provider_code ?? error.code,
    ...(transactionId ? { transaction_id: transactionId } : {}),
  });
}

function connectionOf(gateway: GatewayRow): string {
  if (gateway.kind !== 'connector' || !gateway.integration_connection_id) {
    throw new ApiError({ code: 'INTERNAL' });
  }
  return gateway.integration_connection_id;
}

/** Calls a method of the gateway's connection; a timeout is `ExtensionTimeout`, an error `ConnectorFailure`. */
export async function callConnector(
  deps: PaymentsDependencies,
  gateway: GatewayRow,
  method: string,
  input: unknown,
  options: { idempotencyKey?: string; background?: boolean } = {},
): Promise<unknown> {
  const result = await deps.connectors.invoke(connectionOf(gateway), method, input, options);
  if (result.ok) return result.output;
  if (result.error.code === 'TIMEOUT') throw new ExtensionTimeout();
  throw new ConnectorFailure(result.error);
}

const SESSION_RESULT: Partial<Record<TransactionResult['result'], SessionResponse['result']>> = {
  authorize_success: 'AUTHORIZATION_SUCCESS',
  authorize_failure: 'AUTHORIZATION_FAILURE',
  authorize_action_required: 'AUTHORIZATION_ACTION_REQUIRED',
  authorize_pending: 'AUTHORIZATION_REQUEST',
  charge_success: 'CHARGE_SUCCESS',
  charge_failure: 'CHARGE_FAILURE',
  charge_action_required: 'CHARGE_ACTION_REQUIRED',
  charge_pending: 'CHARGE_REQUEST',
};

/** A connector's initialize/process result as a §9.6 session response (`undefined`: unusable). */
export function sessionResponseOf(output: unknown): SessionResponse | undefined {
  const result = output as TransactionResult;
  const mapped = SESSION_RESULT[result.result];
  if (!mapped) return undefined;
  return {
    result: mapped,
    amount: result.amount?.amount ?? null,
    psp_reference: result.psp_reference ?? null,
    message: result.message ?? null,
    failure_code: result.failure_code ?? null,
    action: result.action ? { ...result.action } : null,
    data: result.data ?? null,
    external_url: result.external_url ?? null,
    payment_method_details: result.method_details ?? null,
  };
}

const ACTION_RESULT: Partial<
  Record<TransactionResult['result'], NonNullable<ActionResponse>['result']>
> = {
  charge_success: 'CHARGE_SUCCESS',
  charge_failure: 'CHARGE_FAILURE',
  charge_pending: null,
  refund_success: 'REFUND_SUCCESS',
  refund_failure: 'REFUND_FAILURE',
  refund_pending: null,
  cancel_success: 'CANCEL_SUCCESS',
  cancel_failure: 'CANCEL_FAILURE',
  cancel_pending: null,
};

/** A connector's capture/refund/cancel result as a §9.6 action response. */
export function actionResponseOf(output: unknown): ActionResponse {
  const result = output as TransactionResult;
  const mapped = ACTION_RESULT[result.result];
  if (mapped === undefined) return null;
  return {
    result: mapped,
    amount: result.amount?.amount ?? null,
    psp_reference: result.psp_reference ?? null,
    message: result.message ?? null,
    failure_code: result.failure_code ?? null,
  };
}

/** The connector method of each action (F24 §9.6.2). */
export const CONNECTOR_ACTION_METHOD = { charge: 'capture', refund: 'refund', cancel: 'cancel' };

/** `https://{slug}.{region}.api.{platform}/payments/webhooks/{pgc}/{token}` (F16 §5.1). */
export async function webhookUrl(
  deps: Pick<PaymentsDependencies, 'platformDomain'>,
  environmentId: string,
  gatewayPublicId: string,
  token: string | null,
): Promise<string | null> {
  if (!token) return null;
  const found = await db.execute<{ slug: string; region_code: string }>(
    sql`select slug, region_code from scope_resolution.environment_by_id(${environmentId}::uuid)`,
  );
  const environment = found.rows[0];
  if (!environment) return null;
  return `https://${environment.slug}.${environment.region_code}.api.${deps.platformDomain}/payments/webhooks/${gatewayPublicId}/${token}`;
}
