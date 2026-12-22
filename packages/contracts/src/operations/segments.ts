// F19 §9.3 audiences (slice F19.5 part 1). On screen "audience", in code `segment`.
import { z } from 'zod';
import { AudienceDefinitionSchema } from '../campaigns/definition.js';
import { eventRegistry } from '../events.js';
import { registry } from './registry.js';
import { ExpectedVersionSchema, listInput, listOutput } from '../list.js';

const Ref = z.string().min(1).max(100);
const Timestamp = z.iso.datetime();

export const SegmentSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['dynamic']),
  definition: AudienceDefinitionSchema,
  member_count: z.number().int(),
  /** Members who agreed to marketing email and whose address is not blocked. */
  member_count_reachable_email: z.number().int(),
  counted_at: Timestamp.nullable(),
  version: z.number().int(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Segment = z.infer<typeof SegmentSchema>;

const Name = z.string().trim().min(1).max(120);
const Description = z.string().max(1000).nullable();

export const segmentCreate = registry.define({
  name: 'segment.create',
  surface: 'admin',
  kind: 'create',
  title: 'Create an audience',
  summary:
    'Saves a rule that picks customers (grammar of F19 §8.4) under a name, and counts who matches now. At most 500 audiences.',
  input: z.object({
    name: Name,
    description: Description.optional(),
    definition: AudienceDefinitionSchema,
  }),
  output: SegmentSchema,
  permissions: ['segments:write'],
});

export const segmentUpdate = registry.define({
  name: 'segment.update',
  surface: 'admin',
  kind: 'update',
  title: 'Update an audience',
  summary:
    'Changes the name, description or rule. A changed rule starts a new baseline for the daily comparison: nobody counts as newly entered because of the edit.',
  input: z.object({
    id: Ref,
    expected_version: ExpectedVersionSchema.optional(),
    name: Name.optional(),
    description: Description.optional(),
    definition: AudienceDefinitionSchema.optional(),
  }),
  output: SegmentSchema,
  permissions: ['segments:write'],
});

export const segmentGet = registry.define({
  name: 'segment.get',
  surface: 'admin',
  kind: 'get',
  title: 'Get an audience',
  summary: 'One audience with its rule and the counts of the last time it was counted.',
  input: z.object({ id: Ref }),
  output: SegmentSchema,
  permissions: ['segments:read'],
});

export const segmentList = registry.define({
  name: 'segment.list',
  surface: 'admin',
  kind: 'list',
  title: 'List audiences',
  summary: 'The saved audiences with their counts, newest first.',
  input: listInput(),
  output: listOutput(SegmentSchema),
  permissions: ['segments:read'],
});

export const segmentDelete = registry.define({
  name: 'segment.delete',
  surface: 'admin',
  kind: 'delete',
  title: 'Delete an audience',
  summary:
    'Archives the audience. Refused with `DEPENDENCY` while an automation starts from it (BR-F19-24).',
  input: z.object({ id: Ref }),
  output: z.object({ id: z.string(), deleted: z.literal(true) }),
  permissions: ['segments:delete'],
});

export const segmentPreview = registry.define({
  name: 'segment.preview',
  surface: 'admin',
  kind: 'read_action',
  title: 'Preview an audience',
  summary:
    'How many customers a rule picks right now, how many of them can receive marketing email, and a few of them. Nothing is saved.',
  input: z.object({
    definition: AudienceDefinitionSchema,
    sample_size: z.number().int().min(0).max(50).optional(),
  }),
  output: z.object({
    count: z.number().int(),
    reachable: z.object({ email: z.number().int() }),
    /** `name` and `email_masked` need `customers:read`; without it the sample is empty. */
    sample: z.array(
      z.object({ customer_id: z.string(), name: z.string().nullable(), email_masked: z.string() }),
    ),
  }),
  permissions: ['segments:read'],
});

// ---------------------------------------------------------------------------------------------
// §10.1: who entered or left an audience that starts an automation, from the daily comparison.

const MembershipData = z.object({ segment_id: z.string(), customer_id: z.string() });
const sample = {
  segment_id: 'seg_2KqX7mQ2nWc9RtYb1KzLpE',
  customer_id: 'cus_2KqX7mQ2nWc9RtYb1KzLpF',
};

export const segmentEntered = eventRegistry.define({
  type: 'segment.entered',
  emitterModule: 'F19',
  subjectType: 'segment',
  description: 'A customer newly matches an audience that starts an automation.',
  data: MembershipData,
  sample: { ...sample },
  requiredPermission: 'segments:read',
});

export const segmentExited = eventRegistry.define({
  type: 'segment.exited',
  emitterModule: 'F19',
  subjectType: 'segment',
  description: 'A customer no longer matches an audience that starts an automation.',
  data: MembershipData,
  sample: { ...sample },
  requiredPermission: 'segments:read',
});
