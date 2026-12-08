// F04 §9.6: the sync extension point registry, read-only. Handler: apps/api/src/extensions.
import { z } from 'zod';
import { ExtensionPointViewSchema, EXTENSION_MULTIPLICITIES } from '../extension-points.js';
import { registry } from './registry.js';

export const extensionPointList = registry.define({
  name: 'extension_point.list',
  surface: 'admin',
  kind: 'list',
  title: 'List sync extension points',
  summary:
    'Lists the synchronous extension points apps can implement, with their request and response JSON Schemas, timeout, cache, multiplicity and failure mode.',
  input: z.object({
    owner_module: z
      .string()
      .regex(/^F\d{2}$/)
      .optional(),
    multiplicity: z.enum(EXTENSION_MULTIPLICITIES).optional(),
    search: z.string().max(100).optional(),
  }),
  output: z.object({ items: z.array(ExtensionPointViewSchema) }),
  access: 'authenticated',
  permissions: [],
});
