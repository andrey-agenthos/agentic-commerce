// Forms from a definition's JSON Schema (F24 §12.2): `credentials_schema` and `settings_schema`
// are small flat objects (string, enum, boolean, number). Credential fields are secret unless
// `x-secret` is false (F24 §5.1); a setting is secret only when `x-secret` is true.

export type FieldKind = 'text' | 'secret' | 'select' | 'switch' | 'number' | 'textarea';

export type SchemaField = {
  name: string;
  /** The schema `title`, or the property name. It comes from the definition, not from the UI. */
  label: string;
  description: string | undefined;
  helpUrl: string | undefined;
  kind: FieldKind;
  integer: boolean;
  options: readonly string[];
  required: boolean;
  defaultValue: string | boolean | undefined;
};

export type FieldValues = Record<string, string | boolean>;
export type FieldProblem = { name: string; problem: 'required' | 'number' };

type Property = Record<string, unknown>;

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined);

function kindOf(property: Property, secret: boolean): FieldKind | null {
  if (Array.isArray(property['enum'])) return 'select';
  switch (property['type']) {
    case 'boolean':
      return 'switch';
    case 'number':
    case 'integer':
      return 'number';
    case 'string':
      if (secret) return 'secret';
      return property['x-ui-widget'] === 'textarea' ? 'textarea' : 'text';
    default:
      return null;
  }
}

/** The fields of a flat object schema, in property order; properties of other types are left out. */
export function schemaFields(
  schema: Record<string, unknown>,
  scope: 'credentials' | 'settings',
): SchemaField[] {
  const properties = schema['properties'];
  if (properties === null || typeof properties !== 'object') return [];
  const required = new Set(
    Array.isArray(schema['required']) ? (schema['required'] as unknown[]).map(String) : [],
  );
  const fields: SchemaField[] = [];
  for (const [name, raw] of Object.entries(properties as Record<string, unknown>)) {
    const property = (raw ?? {}) as Property;
    const secretFlag = property['x-secret'];
    const secret = scope === 'credentials' ? secretFlag !== false : secretFlag === true;
    const kind = kindOf(property, secret);
    if (kind === null) continue;
    const fallback = property['default'];
    fields.push({
      name,
      label: asString(property['title']) ?? name,
      description: asString(property['description']),
      helpUrl: asString(property['x-help-url']),
      kind,
      integer: property['type'] === 'integer',
      options: Array.isArray(property['enum']) ? (property['enum'] as unknown[]).map(String) : [],
      required: required.has(name),
      defaultValue:
        typeof fallback === 'string' || typeof fallback === 'boolean'
          ? fallback
          : typeof fallback === 'number'
            ? String(fallback)
            : undefined,
    });
  }
  return fields;
}

/** Starting values: the saved setting, else the schema default, else empty. Credentials start empty. */
export function initialValues(
  fields: readonly SchemaField[],
  current: Record<string, unknown> = {},
): FieldValues {
  const values: FieldValues = {};
  for (const field of fields) {
    const saved = field.kind === 'secret' ? undefined : current[field.name];
    if (field.kind === 'switch') {
      values[field.name] =
        typeof saved === 'boolean'
          ? saved
          : typeof field.defaultValue === 'boolean'
            ? field.defaultValue
            : false;
    } else {
      values[field.name] =
        typeof saved === 'string' || typeof saved === 'number'
          ? String(saved)
          : typeof field.defaultValue === 'string'
            ? field.defaultValue
            : '';
    }
  }
  return values;
}

const isEmpty = (value: string | boolean | undefined) =>
  typeof value === 'string' ? value.trim() === '' : false;

/** Required fields filled and numbers numeric; `partial` (replacing credentials) keeps empty ones as they are. */
export function validateFields(
  fields: readonly SchemaField[],
  values: FieldValues,
  options: { partial?: boolean } = {},
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  for (const field of fields) {
    const value = values[field.name];
    if (isEmpty(value)) {
      if (field.required && !options.partial)
        problems.push({ name: field.name, problem: 'required' });
    } else if (field.kind === 'number' && typeof value === 'string') {
      const parsed = Number(value);
      if (!Number.isFinite(parsed) || (field.integer && !Number.isInteger(parsed))) {
        problems.push({ name: field.name, problem: 'number' });
      }
    }
  }
  return problems;
}

/** The object sent to the API: empty fields are left out, numbers are numbers. */
export function toPayload(
  fields: readonly SchemaField[],
  values: FieldValues,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (field.kind === 'switch') payload[field.name] = value === true;
    else if (typeof value === 'string' && value.trim() !== '') {
      payload[field.name] =
        field.kind === 'number' ? Number(value) : field.kind === 'secret' ? value : value.trim();
    }
  }
  return payload;
}
