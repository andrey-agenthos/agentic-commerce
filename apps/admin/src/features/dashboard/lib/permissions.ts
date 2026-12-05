import type { MessageDescriptor } from '../../../shared/i18n';

/** True when the effective permission codes contain `code` (F25 8.1 `visible_if`, one code). */
export function can(permissions: readonly string[], code: string): boolean {
  return permissions.includes(code);
}

/** Thrown by a route that needs a permission the user lacks; rendered as the 403 page (BR-F25-14). */
export class ForbiddenError extends Error {
  readonly permission: string;
  readonly section: MessageDescriptor;

  constructor(permission: string, section: MessageDescriptor) {
    super(`Missing permission ${permission}`);
    this.name = 'ForbiddenError';
    this.permission = permission;
    this.section = section;
  }
}
