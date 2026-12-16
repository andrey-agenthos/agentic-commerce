import type { ExtensionPoint } from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import type { z } from 'zod';
import type { AppCallResult, AppCarriers } from '../shipping/carriers/runtime.js';
import type { SyncExtensionClient } from './client.js';

/**
 * F17's app carriers (`carrier_account.carrier = custom_app`, F17 §9.8) over the sync extension
 * framework (F04.11): each adapter function is one `carrier.*` point, exclusive per account,
 * implemented by the sync endpoint of the account's app. Called inside F17's operation scope.
 */
export class AppCarrierExtensions implements AppCarriers {
  constructor(private readonly client: SyncExtensionClient) {}

  async call<P extends ExtensionPoint>(
    point: P,
    appId: string,
    data: z.input<P['request']>,
  ): Promise<AppCallResult<z.output<P['response']>>> {
    const scope = currentScope();
    if (scope?.kind !== 'environment') return { ok: false, reason: 'no_environment' };
    const outcome = await this.client.callExclusive(
      point,
      { environment: { id: scope.environmentId, organizationId: scope.organizationId }, appId },
      data,
    );
    return outcome.ok ? { ok: true, value: outcome.value } : { ok: false, reason: outcome.reason };
  }
}
