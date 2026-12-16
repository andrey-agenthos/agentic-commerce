import type { PropertiesSchema } from '@commerce/contracts';
import type { schema } from '@commerce/db';

// Value checks of F19 §5.5 (attribute values) and §5.6.1 / §8.2.1 (event properties). Pure
// functions: ingestion (F19.2) and the journey `update_attribute` node reuse them.

export const MAX_STRING_LENGTH = 2048;
export const MAX_LIST_ITEMS = 100;
export const MAX_LIST_ITEM_LENGTH = 256;
export const MAX_JSON_BYTES = 8 * 1024;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

function isValidDateTime(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return !Number.isNaN(new Date(value).getTime());
}

type AttributeShape = Pick<schema.CustomerAttributeDefinitionRow, 'data_type' | 'enum_options'>;

/**
 * The reason a value does not fit an attribute definition, or null when it fits. `null` values
 * are handled by the caller (they unset the attribute).
 */
export function attributeValueProblem(definition: AttributeShape, value: unknown): string | null {
  switch (definition.data_type) {
    case 'string':
      if (typeof value !== 'string') return 'expected_string';
      return value.length > MAX_STRING_LENGTH ? 'too_long' : null;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? null : 'expected_number';
    case 'boolean':
      return typeof value === 'boolean' ? null : 'expected_boolean';
    case 'date':
      return typeof value === 'string' && isValidDate(value) ? null : 'expected_date';
    case 'datetime':
      return typeof value === 'string' && isValidDateTime(value) ? null : 'expected_datetime';
    case 'enum': {
      if (typeof value !== 'string') return 'expected_enum';
      const options = definition.enum_options ?? [];
      return options.some((option) => option.value === value) ? null : 'unknown_option';
    }
    case 'string_list':
      if (!Array.isArray(value)) return 'expected_string_list';
      if (value.length > MAX_LIST_ITEMS) return 'too_many_items';
      return value.every((item) => typeof item === 'string' && item.length <= MAX_LIST_ITEM_LENGTH)
        ? null
        : 'expected_string_list';
    case 'json':
      return Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_JSON_BYTES ? 'too_large' : null;
  }
}

export type PropertyCheck = {
  missing: string[];
  mismatched: { property: string; expected: string }[];
  unknown: string[];
};

function propertyFits(spec: PropertiesSchema['properties'][string], value: unknown): boolean {
  switch (spec.type) {
    case 'string':
      return (
        typeof value === 'string' &&
        (spec.max_length === undefined || value.length <= spec.max_length)
      );
    case 'number':
      return (
        typeof value === 'number' &&
        Number.isFinite(value) &&
        (spec.min === undefined || value >= spec.min) &&
        (spec.max === undefined || value <= spec.max)
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'datetime':
      return typeof value === 'string' && isValidDateTime(value);
    case 'money': {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
      const money = value as Record<string, unknown>;
      const amount = money.amount;
      return (
        (typeof amount === 'string'
          ? /^-?\d+(\.\d+)?$/.test(amount)
          : typeof amount === 'number') &&
        typeof money.currency === 'string' &&
        /^[A-Z]{3}$/.test(money.currency)
      );
    }
    case 'id':
      return (
        typeof value === 'string' &&
        value.length > 0 &&
        value.length <= 200 &&
        (spec.id_prefix === undefined || value.startsWith(`${spec.id_prefix}_`))
      );
    case 'enum':
      return typeof value === 'string' && (spec.values ?? []).includes(value);
    case 'string_list':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    case 'object':
      return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
}

/** §8.2.1: compares event properties with the registered schema. */
export function checkEventProperties(
  propertiesSchema: PropertiesSchema,
  properties: Record<string, unknown>,
): PropertyCheck {
  const missing: string[] = [];
  const mismatched: { property: string; expected: string }[] = [];
  const unknown: string[] = [];
  for (const [name, spec] of Object.entries(propertiesSchema.properties)) {
    const value = properties[name];
    if (value === undefined || value === null) {
      if (spec.required) missing.push(name);
      continue;
    }
    if (!propertyFits(spec, value)) mismatched.push({ property: name, expected: spec.type });
  }
  if (!propertiesSchema.additional_properties) {
    for (const name of Object.keys(properties)) {
      if (!(name in propertiesSchema.properties)) unknown.push(name);
    }
  }
  return { missing, mismatched, unknown };
}

export function isPropertyCheckClean(check: PropertyCheck): boolean {
  return check.missing.length === 0 && check.mismatched.length === 0 && check.unknown.length === 0;
}

/** A stored `properties_schema` (jsonb, `{}` by default) in its full shape. */
export function normalizePropertiesSchema(raw: unknown): PropertiesSchema {
  const value = (raw ?? {}) as Partial<PropertiesSchema>;
  return {
    properties: value.properties ?? {},
    additional_properties: value.additional_properties ?? true,
  };
}
