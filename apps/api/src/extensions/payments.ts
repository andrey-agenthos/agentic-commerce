import {
  paymentGatewayInitializeSession,
  paymentTransactionCancelRequested,
  paymentTransactionChargeRequested,
  paymentTransactionInitializeSession,
  paymentTransactionProcessSession,
  paymentTransactionRefundRequested,
  type ExtensionPoint,
} from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import {
  ExtensionTimeout,
  type ActionResponse,
  type AppGatewayRef,
  type PaymentAppExtensions,
  type SessionResponse,
} from '../payments/ports.js';
import type { z } from 'zod';
import type { SyncExtensionClient } from './client.js';

/** Thrown for every failure but a timeout; F16 turns it into `EXTENSION_FAILED`. */
export class PaymentExtensionFailed extends Error {
  constructor(
    readonly point: string,
    readonly reason: string,
  ) {
    super(`Payment app extension ${point} failed: ${reason}.`);
    this.name = 'PaymentExtensionFailed';
  }
}

const ACTION_POINTS = {
  charge: paymentTransactionChargeRequested,
  refund: paymentTransactionRefundRequested,
  cancel: paymentTransactionCancelRequested,
} as const;

/**
 * F16's `PaymentAppExtensions` over the sync extension framework (F04.11): each method is one
 * `payment.*` point, exclusive per gateway, implemented by the sync endpoint of the gateway's app
 * (`webhook_endpoint.app_id`). F16 calls them inside its operation's transaction, whose
 * environment scope says where the endpoint lives.
 */
export class AppPaymentExtensions implements PaymentAppExtensions {
  constructor(private readonly client: SyncExtensionClient) {}

  async gatewayInitializeSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<{ data: Record<string, unknown> | null }> {
    const value = await this.#call(paymentGatewayInitializeSession, gateway, payload);
    return { data: value.data ?? null };
  }

  async transactionInitializeSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<SessionResponse> {
    return (await this.#call(
      paymentTransactionInitializeSession,
      gateway,
      payload,
    )) as SessionResponse;
  }

  async transactionProcessSession(
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<SessionResponse> {
    return (await this.#call(
      paymentTransactionProcessSession,
      gateway,
      payload,
    )) as SessionResponse;
  }

  async transactionActionRequested(
    gateway: AppGatewayRef,
    action: 'charge' | 'refund' | 'cancel',
    payload: Record<string, unknown>,
  ): Promise<ActionResponse> {
    const value = await this.#call(ACTION_POINTS[action], gateway, payload);
    return value === null ? null : ({ ...value, result: value.result ?? null } as ActionResponse);
  }

  async #call<P extends ExtensionPoint>(
    point: P,
    gateway: AppGatewayRef,
    payload: Record<string, unknown>,
  ): Promise<z.output<P['response']>> {
    const scope = currentScope();
    if (scope?.kind !== 'environment') {
      throw new PaymentExtensionFailed(point.key, 'no_environment');
    }
    const outcome = await this.client.callExclusive(
      point,
      {
        environment: { id: scope.environmentId, organizationId: scope.organizationId },
        appId: gateway.appId,
      },
      payload as z.input<P['request']>,
    );
    if (outcome.ok) return outcome.value;
    // §8.17 of F16: a timeout leaves the request pending; anything else is an extension failure.
    if (outcome.reason === 'timeout') throw new ExtensionTimeout();
    throw new PaymentExtensionFailed(point.key, outcome.reason);
  }
}
