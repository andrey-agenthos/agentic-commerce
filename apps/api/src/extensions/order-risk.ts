import { orderAssessRisk } from '@commerce/contracts';
import { currentScope } from '@commerce/db';
import type { OrderRiskApps, RiskAppAssessment } from '../orders/ports.js';
import type { SyncExtensionClient } from './client.js';

/**
 * F18's `OrderRiskApps` over the sync extension framework (F04.11): `order.assess_risk`, exclusive,
 * answered by the channel's risk app (`channel_order_settings.risk_app_id`). Fail-open (§8.15):
 * every failure is null and the order keeps the built-in score.
 */
export class AppRiskExtensions implements OrderRiskApps {
  constructor(private readonly client: SyncExtensionClient) {}

  async assess(appId: string, request: Record<string, unknown>): Promise<RiskAppAssessment | null> {
    const scope = currentScope();
    if (scope?.kind !== 'environment') return null;
    const outcome = await this.client.callExclusive(
      orderAssessRisk,
      { environment: { id: scope.environmentId, organizationId: scope.organizationId }, appId },
      request,
    );
    return outcome.ok ? outcome.value : null;
  }
}
