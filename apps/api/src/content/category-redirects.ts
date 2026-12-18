import type { RedirectRequest, RedirectService } from '../categories/ports.js';
import type { OperationContext } from '../gateway/handlers.js';
import type { ContentDependencies } from './ports.js';
import { reclaimPath, upsertRedirect } from './redirect.handlers.js';

const ORIGIN = {
  category_moved: 'auto_path_change',
  category_slug_changed: 'auto_slug_change',
  category_deleted: 'auto_delete',
} as const;

/**
 * F21 behind the F08 `RedirectService` port (BR-F08-12, BR-F21-44): a moved or renamed
 * category gets an exact 301 from its old path to the category itself; a deleted one to the
 * path the categories module chose (its parent).
 */
export class ContentCategoryRedirects implements RedirectService {
  constructor(private readonly deps: ContentDependencies) {}

  async create(redirects: readonly RedirectRequest[], context: OperationContext): Promise<void> {
    for (const request of redirects) {
      const deleted = request.reason === 'category_deleted';
      if (!deleted) await reclaimPath(context, request.to, request.locale ?? null);
      await upsertRedirect(
        context,
        {
          match_type: 'exact',
          source_path: request.from,
          locale: request.locale ?? null,
          status_code: 301,
          origin: ORIGIN[request.reason],
          origin_entity_type: 'category',
          origin_entity_id: request.categoryId,
          ...(deleted
            ? { target_type: 'path' as const, target_path: request.to }
            : {
                target_type: 'entity' as const,
                target_entity_type: 'category' as const,
                target_entity_id: request.categoryId,
              }),
        },
        // The category's path after the change is the one the request names.
        () => Promise.resolve(request.to),
        this.deps,
      );
    }
  }
}
