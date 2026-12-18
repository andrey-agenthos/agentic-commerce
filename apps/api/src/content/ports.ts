import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';

// Ports of the F21 content module (slice F21.3).

export type ContentDependencies = {
  audit: AuditWriter;
  /** Active, non-default locales of the environment (F05.7). */
  locales: CategoryLocales;
};

export type ContentModuleOptions = Partial<ContentDependencies>;

export function resolveContentDependencies(
  options: ContentModuleOptions = {},
): ContentDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
  };
}
