/** Thrown when database access breaks the scoped-transaction rules of 06 §3. */
export class ScopeError extends Error {
  override readonly name = 'ScopeError';
}

export type DatabaseError = {
  code: string;
  constraint: string | null;
  /** The table the refused statement or constraint belongs to. */
  table: string | null;
  /** The columns of a violated key, or the column that was null. */
  columns: string[];
};

/**
 * The Postgres error (SQLSTATE) or lost connection (`ECONNREFUSED`, …) behind a failure, wherever a
 * driver or ORM wrapped it; undefined when the failure is something else.
 */
export function databaseErrorOf(error: unknown): DatabaseError | undefined {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; depth += 1) {
    const { code, constraint, severity, table, column, detail } = current as Partial<
      Record<'code' | 'constraint' | 'severity' | 'table' | 'column' | 'detail', unknown>
    >;
    const fromPostgres = typeof severity === 'string' || CONNECTION_ERRORS.has(String(code));
    if (typeof code === 'string' && fromPostgres) {
      return {
        code,
        constraint: text(constraint),
        table: text(table),
        columns: text(column) === null ? keyColumns(text(detail)) : [String(column)],
      };
    }
    if (LOST_CONNECTION.test(current.message)) {
      return { code: '08006', constraint: null, table: null, columns: [] };
    }
    current = current.cause;
  }
  return undefined;
}

const text = (value: unknown) => (typeof value === 'string' ? value : null);

/** `Key (environment_id, lower(name))=(…) already exists.` → `['environment_id', 'name']`. */
function keyColumns(detail: string | null): string[] {
  const list = /^Key \((.*?)\)=\(/.exec(detail ?? '')?.[1];
  if (list === undefined) return [];
  return list
    .split(', ')
    .flatMap((part) => /([a-z_][a-z0-9_]*)(?:::[a-z ]+)?\)*$/.exec(part)?.[1] ?? []);
}

const CONNECTION_ERRORS = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND']);
const LOST_CONNECTION = /^Connection terminated|^timeout exceeded when trying to connect/;

/** A deadlock or serialization failure: the transaction rolled back and the same work can run again. */
export function isRetryableConflict(error: unknown): boolean {
  const code = databaseErrorOf(error)?.code;
  return code === '40P01' || code === '40001';
}
