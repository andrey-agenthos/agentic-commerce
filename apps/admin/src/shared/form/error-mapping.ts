import type { ErrorBody } from '@commerce/contracts';

type ErrorItem = ErrorBody['errors'][number];

export type FieldError = { name: string; message: string };
export type FormError = { code: string; message: string };

export type MappedErrors = {
  /** Messages for inputs that exist on the page. */
  fields: FieldError[];
  /** Everything else: the error summary at the top (role="alert"). */
  form: FormError[];
};

/** `variants[2].price.amount` → `variants.2.price.amount`, the path React Hook Form uses. */
export function toFormPath(field: string): string {
  return field.replaceAll(/\[(\d+)\]/g, '.$1');
}

/**
 * F25 8.11: an error with a `field` that maps to a rendered input is attached to it; the rest go
 * to the form-level summary. `isRendered` answers for a form path ("is there an input for it?").
 */
export function mapApiErrors(
  items: readonly ErrorItem[],
  isRendered: (path: string) => boolean,
): MappedErrors {
  const fields: FieldError[] = [];
  const form: FormError[] = [];
  for (const item of items) {
    const path = item.field ? toFormPath(item.field) : null;
    if (path && isRendered(path)) fields.push({ name: path, message: item.message });
    else form.push({ code: item.code, message: item.message });
  }
  return { fields, form };
}
