import { invoiceGenerate } from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import type { z } from 'zod';
import {
  NoInvoiceProviders,
  type InvoiceProviderAnswer,
  type InvoiceProviders,
} from '../orders/ports.js';
import type { SyncExtensionClient } from './client.js';

/**
 * F18's invoice providers over the sync extension framework (F04.11): `invoice.generate`,
 * exclusive per channel (`invoice_app_id`). F24 connectors are not built yet: that part fails.
 */
export class AppInvoiceProviders implements InvoiceProviders {
  readonly #connectors = new NoInvoiceProviders();

  constructor(private readonly client: SyncExtensionClient) {}

  async generate(input: {
    appId: string;
    payload: Record<string, unknown>;
  }): Promise<InvoiceProviderAnswer> {
    const scope = currentScope();
    if (scope?.kind !== 'environment') throw new Error('invoice.generate: no environment scope');
    const outcome = await this.client.callExclusive(
      invoiceGenerate,
      {
        environment: { id: scope.environmentId, organizationId: scope.organizationId },
        appId: input.appId,
      },
      input.payload as z.input<(typeof invoiceGenerate)['request']>,
    );
    if (!outcome.ok) throw new Error(`invoice.generate failed: ${outcome.reason}`);
    return outcome.value;
  }

  createWithConnector(): Promise<InvoiceProviderAnswer> {
    return this.#connectors.createWithConnector();
  }
}
