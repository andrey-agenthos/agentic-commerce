import type { RedirectRequest, RedirectService } from '../categories/ports.js';
import { environmentOf } from '../attributes/support.js';
import type { OperationContext } from '../gateway/handlers.js';
import { autoRule, deletedTargetOf } from './page-redirects.js';
import type { ContentDependencies } from './ports.js';
import { reclaimPath } from './redirect.handlers.js';
import { deletedBehaviorOf, loadSeoSettings } from './seo-settings.js';

const ORIGIN = {
  category_moved: 'auto_path_change',
  category_slug_changed: 'auto_slug_change',
  category_deleted: 'auto_delete',
} as const;

/**
 * F21 behind the F08 `RedirectService` port (BR-F08-12, BR-F21-44): a moved or renamed
 * category gets an exact 301 from its old path to the category itself. The path of a deleted one
 * goes to the category the merchant picked for its products, else it follows
 * `deleted_entity_behavior.category` (BR-F21-45).
 */
export class ContentCategoryRedirects implements RedirectService {
  constructor(private readonly deps: ContentDependencies) {}

  async create(redirects: readonly RedirectRequest[], context: OperationContext): Promise<void> {
    const settings = await loadSeoSettings(environmentOf(context).id);
    for (const request of redirects) {
      const deleted = request.reason === 'category_deleted';
      if (!deleted) await reclaimPath(context, request.to, request.locale ?? null);
      const behavior = request.heir?.chosen
        ? 'redirect_parent'
        : deletedBehaviorOf(settings).category;
      const target = deleted
        ? deletedTargetOf(
            behavior,
            request.heir?.id ? { type: 'category', id: request.heir.id } : null,
          )
        : {
            target_type: 'entity' as const,
            target_entity_type: 'category' as const,
            target_entity_id: request.categoryId,
            status_code: 301,
          };
      if (target === null) continue;
      await autoRule(
        context,
        this.deps,
        { path: request.from, locale: request.locale ?? null },
        {
          ...target,
          origin: ORIGIN[request.reason],
          origin_entity_type: 'category',
          origin_entity_id: request.categoryId,
        },
        target.target_entity_type === 'home' ? '/' : request.to,
      );
    }
  }
}
