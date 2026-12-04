/** Thrown when database access breaks the scoped-transaction rules of 06 §3. */
export class ScopeError extends Error {
  override readonly name = 'ScopeError';
}
