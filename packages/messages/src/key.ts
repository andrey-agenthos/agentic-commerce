import { isRegisteredNamespace } from './namespaces.js';

/**
 * BR-F26-01: `<namespace>.<area>.<name>[.<qualifier>…]`, three to six segments. Error codes keep
 * their UPPER_SNAKE spelling as the last segment and may sit directly under `errors`
 * (`errors.INSUFFICIENT_STOCK`). The same pattern is the CHECK constraint on `ui_message.key`.
 */
export const MESSAGE_KEY_PATTERN =
  /^[a-z][a-z0-9_]{1,31}(?:\.[a-z0-9_]+){0,4}\.(?:[a-z0-9_]+|[A-Z][A-Z0-9_]*)$/;

const ERROR_CODE_SEGMENT = /^[A-Z][A-Z0-9_]*$/;

export function namespaceOf(key: string): string {
  const dot = key.indexOf('.');
  return dot === -1 ? key : key.slice(0, dot);
}

/** Returns a reason, or `null` when the key is well formed. */
export function keyFormatProblem(key: string): string | null {
  if (!MESSAGE_KEY_PATTERN.test(key)) {
    return 'must be <namespace>.<area>.<name> in lower snake case (the last segment of an error code may be UPPER_SNAKE)';
  }
  const segments = key.split('.');
  const last = segments[segments.length - 1] ?? '';
  if (segments.length < 3 && !(namespaceOf(key) === 'errors' && ERROR_CODE_SEGMENT.test(last))) {
    return 'needs at least three segments: <namespace>.<area>.<name>';
  }
  if (!isRegisteredNamespace(namespaceOf(key))) {
    return `namespace "${namespaceOf(key)}" is not registered (see NAMESPACES)`;
  }
  return null;
}
