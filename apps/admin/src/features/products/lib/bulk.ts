import { ApiRequestError } from '@commerce/api-client';
import type { CatalogBulkResult } from '../api/catalog-contracts';

/** Runs `action` for each id in turn and reports it like a bulk operation answers (F07 §12.1). */
export async function runEach(
  ids: readonly string[],
  action: (id: string) => Promise<unknown>,
): Promise<CatalogBulkResult> {
  const results: CatalogBulkResult['results'] = [];
  for (const id of ids) {
    try {
      await action(id);
      results.push({ id, status: 'ok', error: null });
    } catch (failure) {
      const item = failure instanceof ApiRequestError ? failure.body?.errors[0] : undefined;
      results.push({
        id,
        status: 'failed',
        error: {
          code: item?.code ?? 'UNKNOWN',
          ...(item?.message ? { message: item.message } : {}),
        },
      });
    }
  }
  const failed = results.filter((item) => item.status === 'failed').length;
  return { results, ok: results.length - failed, failed, bulk_operation: null };
}

/** The `ids`/`filter`/`catalog_filter` part of `product.bulk_update` for a list selection. */
export function selectionInput(
  request:
    | { kind: 'ids'; ids: readonly string[] }
    | {
        kind: 'all_matching';
        filter: string | undefined;
        extra: Readonly<Record<string, unknown>> | undefined;
      },
) {
  if (request.kind === 'ids') return { ids: [...request.ids] };
  const catalog = request.extra?.['catalog_filter'];
  return {
    ...(request.filter ? { filter: request.filter } : {}),
    ...(typeof catalog === 'string' ? { catalog_filter: catalog } : {}),
  };
}
