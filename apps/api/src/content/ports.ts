import type { AuditWriter } from '../audit/ports.js';
import { DatabaseAuditWriter } from '../audit/writer.js';
import { DatabaseAttributeAssignments } from '../attributes/assignments.js';
import { resolveAttributeDependencies } from '../attributes/attributes.module.js';
import { DerivedPreviewKeys, type PreviewKeys } from '../layouts/preview.js';
import { DbCategoryLocales, type CategoryLocales } from '../categories/ports.js';

// Ports of the F21 content module (slice F21.3).

/** What F21 uses of the F06 assignment service. */
export type PageAttributes = Pick<
  DatabaseAttributeAssignments,
  | 'set'
  | 'missingRequired'
  | 'assigned'
  | 'storefrontPages'
  | 'pageFacets'
  | 'pagesHolding'
  | 'deleteHeld'
>;

export type ContentDependencies = {
  audit: AuditWriter;
  /** Active, non-default locales of the environment (F05.7). */
  locales: CategoryLocales;
  /** `env_preview_key` of page preview tokens (§9.2), the same as of F27 layouts. */
  previewKeys: PreviewKeys;
  /** The attribute values of pages (F06 §8.1). */
  attributes: PageAttributes;
};

export type ContentModuleOptions = Partial<ContentDependencies>;

export function resolveContentDependencies(
  options: ContentModuleOptions = {},
): ContentDependencies {
  return {
    audit: options.audit ?? new DatabaseAuditWriter(),
    locales: options.locales ?? new DbCategoryLocales(),
    previewKeys: options.previewKeys ?? new DerivedPreviewKeys(),
    attributes:
      options.attributes ?? new DatabaseAttributeAssignments(resolveAttributeDependencies()),
  };
}
