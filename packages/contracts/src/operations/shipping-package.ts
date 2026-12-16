// F17 §9.4 shipping packages and §9.5 `delivery.pack_preview` (slice F17.5): the boxes a store
// ships in, the packing estimate of §8.7 and the package events of §10.1.
// Handlers: apps/api/src/shipping/packages.
import { z } from 'zod';
import { eventRegistry } from '../events.js';
import { listInput, listOutput } from '../list.js';
import { registry } from './registry.js';

export const PACKAGE_TYPES = ['box', 'envelope', 'soft_pack', 'tube', 'pallet'] as const;
export const MAX_SHIPPING_PACKAGES = 200;
/** Wall thickness added to each inner side when a package has no outer dimensions (§5.11). */
export const DEFAULT_PACKAGE_WALL_MM = 5;

const Json = z.record(z.string(), z.unknown());
const Nullable = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const Reference = z.string().min(1).max(300);
/** A length in mm (2 decimals) or a weight in grams (3 decimals) as a decimal string. */
const Measure = z.string().regex(/^\d{1,9}(\.\d{1,3})?$/);

export const ShippingPackageSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(PACKAGE_TYPES),
  /** Usable inner sides, longest first (normalized on save). */
  inner: z.object({ length_mm: z.string(), width_mm: z.string(), height_mm: z.string() }),
  /** Outer sides as entered, or null (inner + 2 × 5 mm wall is used). */
  outer: z
    .object({ length_mm: z.string(), width_mm: z.string(), height_mm: z.string() })
    .nullable(),
  tare_weight_grams: z.string(),
  max_weight_grams: z.string().nullable(),
  carrier_package_codes: z.record(z.string(), z.string()),
  is_default: z.boolean(),
  is_active: z.boolean(),
  sort: z.number().int(),
  metadata: Json,
  private_metadata: Json.optional(),
  version: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type ShippingPackage = z.infer<typeof ShippingPackageSchema>;

const Sides = z.object({ length_mm: Measure, width_mm: Measure, height_mm: Measure });
const CarrierCodes = z
  .record(z.string().regex(/^[a-z0-9_]{2,40}$/), z.string().min(1).max(50))
  .refine((codes) => Object.keys(codes).length <= 50);

const PackageFields = {
  type: z.enum(PACKAGE_TYPES).optional(),
  outer: Nullable(Sides),
  tare_weight_grams: Measure.optional(),
  max_weight_grams: Nullable(Measure),
  carrier_package_codes: CarrierCodes.optional(),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
  sort: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  metadata: Json.optional(),
  private_metadata: Json.optional(),
};

export const shippingPackageList = registry.define({
  name: 'shipping_package.list',
  surface: 'admin',
  kind: 'list',
  title: 'List shipping packages',
  summary:
    'The boxes the store ships in, by sort then name. Filter by type, is_active and is_default; `search` matches the name.',
  input: listInput(),
  output: listOutput(ShippingPackageSchema),
  permissions: ['shipping:read'],
});

export const shippingPackageGet = registry.define({
  name: 'shipping_package.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get a shipping package',
  summary: 'One shipping package.',
  input: z.object({ id: Reference }),
  output: ShippingPackageSchema,
  permissions: ['shipping:read'],
});

export const shippingPackageCreate = registry.define({
  name: 'shipping_package.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create a shipping package',
  summary:
    'Adds a box (inner sides in mm, sorted longest first on save; optional outer sides, each at least the inner side; tare and maximum gross weight in grams). `is_default: true` makes it the one default package of the environment. At most 200 packages.',
  input: z.object({ name: z.string().min(1).max(100), inner: Sides, ...PackageFields }),
  output: ShippingPackageSchema,
  permissions: ['shipping:write'],
});

export const shippingPackageUpdate = registry.define({
  name: 'shipping_package.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update a shipping package',
  summary:
    'Changes the fields of a package; `outer: null` drops the outer sides. Labels already bought keep their parcels.',
  input: z.object({
    id: Reference,
    name: z.string().min(1).max(100).optional(),
    inner: Sides.optional(),
    ...PackageFields,
  }),
  output: ShippingPackageSchema,
  permissions: ['shipping:write'],
});

export const shippingPackageDelete = registry.define({
  name: 'shipping_package.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete a shipping package',
  summary:
    'Deletes a package. Blocked with DEPENDENCY while a carrier service or a method’s label defaults name it as its default package (`details.carrier_accounts`, `details.methods`); deactivate it instead.',
  input: z.object({ id: Reference }),
  output: z.object({ deleted: z.boolean() }),
  permissions: ['shipping:write'],
});

export const shippingPackageSetDefault = registry.define({
  name: 'shipping_package.set_default',
  surface: 'admin',
  kind: 'action',
  title: 'Make a shipping package the default',
  summary:
    'Makes the package the default of the environment (the previous default loses the flag). The default package takes items without dimensions when packing (§8.7).',
  input: z.object({ id: Reference }),
  output: ShippingPackageSchema,
  permissions: ['shipping:write'],
});

/** One parcel of a packing estimate (§8.7). */
export const PackedParcelSchema = z.object({
  /** The package used, or null for a virtual box (the method's parcel limits, or the item itself). */
  package_id: z.string().nullable(),
  package_name: z.string().nullable(),
  /** Outer sides in mm, longest first; null when the parcel has no box and unknown size. */
  outer_mm: z.tuple([z.string(), z.string(), z.string()]).nullable(),
  gross_weight_grams: z.string(),
  /** Dimensional weight of the parcel when the method uses it, else null. */
  volumetric_weight_grams: z.string().nullable(),
  items: z.array(z.object({ variant_id: z.string(), quantity: z.number().int() })),
  dimensions_unknown: z.boolean(),
});

/** The packing summary of a cart for one method (or with no method): §8.6–8.7. */
export const PackingSchema = z.object({
  parcel_count: z.number().int(),
  parcels: z.array(PackedParcelSchema),
  actual_weight_grams: z.string(),
  billable_weight_grams: z.string(),
  tare_weight_grams: z.string(),
  dimensions_unknown: z.boolean(),
  /** `ITEM_TOO_LARGE` when a unit fits no package nor the method's parcel limits. */
  error: z.object({ code: z.literal('ITEM_TOO_LARGE'), variant_id: z.string() }).nullable(),
});
export type Packing = z.infer<typeof PackingSchema>;

export const deliveryPackPreview = registry.define({
  name: 'delivery.pack_preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview packing of a cart',
  summary:
    'Packs the cart lines (variant and quantity) into the active shipping packages with the simple first-fit estimate of §8.7. With `method_id` the method’s parcel limits, divisor and dimensional weight apply. Read-only; staff can override the parcels on the label dialog.',
  input: z.object({
    lines: z
      .array(
        z.object({
          variant_id: z.string().min(1).max(300),
          quantity: z.number().int().min(1).max(10_000),
        }),
      )
      .min(1)
      .max(200),
    method_id: Nullable(Reference),
  }),
  output: PackingSchema.extend({ method_id: z.string().nullable() }),
  permissions: ['shipping:read'],
});

// ---------------------------------------------------------------------------------------------
// Events (§10.1)

export const ShippingPackageEventSchema = ShippingPackageSchema.omit({ private_metadata: true });

const SAMPLE_PACKAGE = {
  id: 'pkg_2KqX7mQ2nWc9RtYb1KzLpE',
  name: 'Box S 30×20×10',
  type: 'box' as const,
  inner: { length_mm: '300.00', width_mm: '200.00', height_mm: '100.00' },
  outer: null,
  tare_weight_grams: '120.000',
  max_weight_grams: '10000.000',
  carrier_package_codes: { inpost: 'A' },
  is_default: true,
  is_active: true,
  sort: 0,
  metadata: {},
  version: 1,
  created_at: '2026-12-06T10:00:00.000Z',
  updated_at: '2026-12-06T10:00:00.000Z',
};

export const shippingPackageCreated = eventRegistry.define({
  type: 'shipping.package.created',
  emitterModule: 'F17',
  subjectType: 'shipping_package',
  description: 'A shipping package was added.',
  data: ShippingPackageEventSchema,
  sample: SAMPLE_PACKAGE,
  requiredPermission: 'shipping:read',
});
export const shippingPackageUpdated = eventRegistry.define({
  type: 'shipping.package.updated',
  emitterModule: 'F17',
  subjectType: 'shipping_package',
  description: 'A shipping package changed (also when it became or stopped being the default).',
  data: ShippingPackageEventSchema,
  sample: SAMPLE_PACKAGE,
  requiredPermission: 'shipping:read',
});
export const shippingPackageDeleted = eventRegistry.define({
  type: 'shipping.package.deleted',
  emitterModule: 'F17',
  subjectType: 'shipping_package',
  description: 'A shipping package was deleted.',
  data: z.object({ id: z.string(), name: z.string() }),
  sample: { id: 'pkg_2KqX7mQ2nWc9RtYb1KzLpE', name: 'Box S 30×20×10' },
  requiredPermission: 'shipping:read',
});
