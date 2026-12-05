import type { AuditWriter } from '../audit/ports.js';
import type { RateProviders } from './providers.js';

/** Whether a rate row is still referenced (F12 `channel_price_rule_run` snapshots, BR-F05-51). */
export interface ExchangeRateUsage {
  isReferenced(base: string, quote: string, effectiveFrom: Date): Promise<boolean>;
}
export class NoExchangeRateUsage implements ExchangeRateUsage {
  isReferenced(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

export type ExchangeRatesDependencies = {
  audit: AuditWriter;
  providers: RateProviders;
  usage: ExchangeRateUsage;
};
