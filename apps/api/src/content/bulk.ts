import { ApiError } from '@commerce/contracts';
import { db } from '@commerce/db';

export type BulkIdsResult = {
  done: number;
  errors: { id: string; code: string; message: string }[];
};

/** Runs `fn` per id in its own savepoint; a refused id does not undo the others. */
export async function eachId(
  ids: Iterable<string>,
  fn: (id: string) => Promise<unknown>,
): Promise<BulkIdsResult> {
  const errors: BulkIdsResult['errors'] = [];
  let done = 0;
  for (const id of new Set(ids)) {
    try {
      await db.transaction(() => fn(id));
      done += 1;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      const [first] = error.items;
      errors.push({ id, code: first?.code ?? 'INTERNAL', message: first?.message ?? '' });
    }
  }
  return { done, errors };
}
