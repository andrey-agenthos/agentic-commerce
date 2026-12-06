import { AUDIT_CATEGORIES, AUDIT_OUTCOMES, type AuditFilter } from '@commerce/contracts';
import { z } from 'zod';

export const RANGES = ['24h', '7d', '30d', 'all'] as const;

/** The URL state of the audit log screen (05 §2: filters are search params). */
export const auditSearchSchema = z.object({
  range: z.enum(RANGES).optional(),
  category: z.enum(AUDIT_CATEGORIES).optional(),
  outcome: z.enum(AUDIT_OUTCOMES).optional(),
  operation: z.string().max(100).optional(),
  resource_type: z.string().max(100).optional(),
  resource_id: z.string().max(100).optional(),
  ip: z.string().max(64).optional(),
  q: z.string().max(200).optional(),
  scope: z.enum(['org']).optional(),
  support: z.boolean().optional(),
  entry: z.string().max(60).optional(),
});
export type AuditSearch = z.infer<typeof auditSearchSchema>;

const HOURS = { '24h': 24, '7d': 24 * 7, '30d': 24 * 30 } as const;

/** The API filter of a search; `from` is computed when the query runs, so the cache key stays stable. */
export function filterOfSearch(search: AuditSearch, now: Date = new Date()): AuditFilter {
  const filter: AuditFilter = {};
  const range = search.range ?? '7d';
  if (range !== 'all')
    filter.from = new Date(now.getTime() - HOURS[range] * 3_600_000).toISOString();
  if (search.category) filter.categories = [search.category];
  if (search.outcome) filter.outcomes = [search.outcome];
  if (search.operation?.trim()) filter.operations = [search.operation.trim()];
  if (search.resource_type?.trim()) filter.resource_type = search.resource_type.trim();
  if (search.resource_id?.trim()) filter.resource_id = search.resource_id.trim();
  if (search.ip?.trim()) filter.ip = search.ip.trim();
  if (search.scope === 'org') filter.organization_level_only = true;
  if (search.support === true) filter.impersonated_only = true;
  return filter;
}

export type ChangeView =
  | { kind: 'value'; before: unknown; after: unknown }
  | { kind: 'redacted' }
  | { kind: 'patch'; operations: readonly { op: string; path: string; value?: unknown }[] }
  | { kind: 'sets'; added: readonly unknown[]; removed: readonly unknown[] }
  | { kind: 'json'; value: unknown };

/** Reads one entry of `changes` as the diff builder wrote it (F02 §8.12). */
export function viewChange(value: unknown): ChangeView {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (record['redacted'] === true) return { kind: 'redacted' };
    if (Array.isArray(record['patch'])) {
      return { kind: 'patch', operations: record['patch'] as { op: string; path: string }[] };
    }
    if ('added' in record || 'removed' in record) {
      return {
        kind: 'sets',
        added: Array.isArray(record['added']) ? record['added'] : [],
        removed: Array.isArray(record['removed']) ? record['removed'] : [],
      };
    }
    if ('old' in record || 'new' in record) {
      return { kind: 'value', before: record['old'] ?? null, after: record['new'] ?? null };
    }
  }
  return { kind: 'json', value };
}
