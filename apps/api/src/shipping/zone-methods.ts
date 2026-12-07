import type { OperationContext } from '../gateway/handlers.js';

// The seam between zones (F17.1) and their methods (F17.2): summaries for the zone pages and the
// copy that `shipping_zone.duplicate` makes. Replaced by the real queries in F17.2.

export type MethodSummary = {
  id: string;
  name: string;
  fulfillment_type: string;
  rate_type: string;
  is_active: boolean;
};

export function methodSummaries(zoneIds: readonly string[]): Promise<Map<string, MethodSummary[]>> {
  void zoneIds;
  return Promise.resolve(new Map());
}

export function copyZoneMethods(
  sourceZoneId: string,
  targetZoneId: string,
  context: OperationContext,
): Promise<void> {
  void sourceZoneId;
  void targetZoneId;
  void context;
  return Promise.resolve();
}
