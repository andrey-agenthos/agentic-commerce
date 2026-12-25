// F06 §8.10, §8.11, §9.2: input type conversion, unit change and the check of held values against
// the current `input_config` (slice F06.8). Handlers: apps/api/src/attributes/conversion.handlers.ts.
import { z } from 'zod';
import { AttributeSchema, INPUT_TYPE_VALUES, UNIT_SYSTEM_VALUES } from './attribute.js';
import { ImpactReportSchema } from './impact.js';
import { registry } from './registry.js';

const Reference = z.string().min(1).max(300);

export const UNIT_CHANGE_MODE_VALUES = ['relabel', 'convert'] as const;
export const MAX_VALIDATE_EXISTING_ITEMS = 1000;

/** What a conversion or unit change returns: the §8.8 report and the attribute as it now is. */
const SchemaChangeOutput = z.object({
  /** False for a preview, a blocked change or a change queued as a bulk operation. */
  applied: z.boolean(),
  attribute: AttributeSchema,
  report: ImpactReportSchema,
});

export const attributeConvertInputType = registry.define({
  name: 'attribute.convert_input_type',
  surface: 'admin',
  kind: 'action',
  title: 'Convert the input type of an attribute',
  summary:
    'Changes the input type along the §8.10 matrix (for example dropdown to multiselect, plain text to rich text, plain text to dropdown). Held values are transformed in place. `dry_run: true` returns the impact report with what would be lost and warnings; a conversion that loses information needs `confirm_lossy: true`. Needs `confirm: true` when owners hold values. Above 10 000 assignments the conversion runs as a bulk operation under a schema-change lock.',
  input: z.object({
    id: Reference,
    to_input_type: z.enum(INPUT_TYPE_VALUES),
    confirm_lossy: z.boolean().optional(),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
    /** The configuration of the new type; default: compatible keys of the old one merged into the defaults. */
    input_config: z.record(z.string(), z.unknown()).optional(),
  }),
  output: SchemaChangeOutput,
  permissions: ['attributes:write'],
  destructive: true,
});

export const attributeChangeUnit = registry.define({
  name: 'attribute.change_unit',
  surface: 'admin',
  kind: 'action',
  title: 'Change the unit of a numeric attribute',
  summary:
    'Changes the unit of a numeric attribute. `relabel` keeps the entered numbers and reads them in the new unit (the base values change); `convert` converts the numbers so the physical values stay (base values unchanged). The unit must belong to the same unit system once values exist. Above 10 000 assignments the change runs as a bulk operation under a schema-change lock.',
  input: z.object({
    id: Reference,
    unit: z.string().min(1).max(16).nullable().optional(),
    /** Only when no value exists yet. */
    unit_system: z.enum(UNIT_SYSTEM_VALUES).optional(),
    unit_label: z.string().min(1).max(32).nullable().optional(),
    mode: z.enum(UNIT_CHANGE_MODE_VALUES),
    dry_run: z.boolean().optional(),
    confirm: z.boolean().optional(),
  }),
  output: SchemaChangeOutput,
  permissions: ['attributes:write'],
  destructive: true,
});

export const attributeValidateExisting = registry.define({
  name: 'attribute.validate_existing',
  surface: 'admin',
  kind: 'read_action',
  title: 'Find held values that no longer pass the attribute rules',
  summary:
    'Checks the values owners hold against the current `input_config` (BR-F06-08) and lists the ones that fail, with the owner and the reason. Values are never rewritten by a tighter configuration; they are re-validated when the owner edits them.',
  input: z.object({
    id: Reference,
    first: z.coerce.number().int().min(1).max(MAX_VALIDATE_EXISTING_ITEMS).optional(),
  }),
  output: z.object({
    invalid_count: z.number().int(),
    items: z.array(
      z.object({
        owner: z.object({ type: z.enum(['product', 'variant', 'page']), id: z.string() }),
        value: z.unknown(),
        reason: z.string(),
        code: z.string(),
      }),
    ),
  }),
  permissions: ['attributes:read'],
});
